package app

// Chat is the question orchestration: ContextBuilder → Go LLM client (with a read-only tool loop).
// Session source of truth: userData/sessions/<id>.jsonl (full transcript);
// chat.json holds the session index.

import (
	"context"
	"dev.guanzhao.app/internal/codetool"
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/ids"
	"dev.guanzhao.app/internal/llm"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxHistoryTurns = 30

type chatRun struct {
	mu      sync.Mutex
	cancel  context.CancelFunc
	queue   []string
	aborted bool
}

func (r *chatRun) enqueue(message string) {
	r.mu.Lock()
	r.queue = append(r.queue, message)
	r.mu.Unlock()
}

func (r *chatRun) drain() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	queued := r.queue
	r.queue = nil
	return queued
}

// Chat is the chat service.
type Chat struct {
	mu          sync.Mutex
	app         *App
	store       *chatStore
	logs        *sessionLog
	engine      *LLMEngine
	workspaceID string
	currentSess string
	emit        func(ChatStreamEvent)
	runs        map[string]*chatRun
}

func NewChat(app *App, store *chatStore, logs *sessionLog) *Chat {
	return &Chat{app: app, store: store, logs: logs, engine: llm.NewEngine(), runs: map[string]*chatRun{}}
}

// SetEmitter injects the event sink (App broadcasts events to windows).
func (c *Chat) SetEmitter(emit func(ChatStreamEvent)) {
	c.mu.Lock()
	c.emit = emit
	c.mu.Unlock()
}

func (c *Chat) send(event ChatStreamEvent) {
	c.mu.Lock()
	emit := c.emit
	c.mu.Unlock()
	if emit != nil {
		emit(event)
	}
}

// SetWorkspaceID records the current project (sessions are archived per project).
func (c *Chat) SetWorkspaceID(id string) {
	c.mu.Lock()
	c.workspaceID = id
	c.mu.Unlock()
}

// SetWorkspace switches project (old runs are not preserved).
func (c *Chat) SetWorkspace(ctx context.Context, root, indexDir string) {
	c.mu.Lock()
	for _, run := range c.runs {
		run.mu.Lock()
		run.aborted = true
		if run.cancel != nil {
			run.cancel()
		}
		run.mu.Unlock()
	}
	c.workspaceID = root
	c.mu.Unlock()
}

func (c *Chat) workspace() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.workspaceID == "" {
		return "default"
	}
	return c.workspaceID
}

// Ask starts a question: validates config and builds context synchronously,
// then answers asynchronously via streaming.
func (c *Chat) Ask(ctx context.Context, req AskRequest) (AskResult, error) {
	question := strings.TrimSpace(req.Question)
	if question == "" {
		return AskResult{}, errors.New("问题不能为空")
	}
	cfg, apiKey := c.app.prefs.Provider()
	if strings.TrimSpace(cfg.Model) == "" {
		return AskResult{}, errors.New("尚未配置模型：请打开设置 → 模型，填写 endpoint / 模型 / API Key 并保存")
	}
	sessionID := req.SessionID
	if sessionID == "" {
		sessionID = ids.New()
	}
	contextText, _ := c.app.BuildContext(req.Scope, question, BudgetForWindow(cfg.ContextWindow))
	c.app.warmDepIndexes()

	c.store.ensureSession(sessionID, c.workspace(), question)
	c.store.addMessage(chatMessage{
		ID: entryID(sessionID, "u"), SessionID: sessionID, Role: "user",
		Content: question, ScopeJSON: scopeJSON(req.Scope), CreatedAt: nowMillis(),
	})
	_ = c.logs.append(sessionID, sessionEntry{
		ID: entryID(sessionID, "u"), Role: "user", Content: question,
	})

	runCtx, cancel := context.WithCancel(context.Background())
	run := &chatRun{cancel: cancel}
	c.mu.Lock()
	c.currentSess = sessionID
	c.runs[sessionID] = run
	c.mu.Unlock()

	go c.run(runCtx, run, sessionID, cfg, apiKey, contextText)
	return AskResult{SessionID: sessionID, Disposition: "started"}, nil
}

// run executes a single question (including the tool loop and queued steer messages).
func (c *Chat) run(ctx context.Context, run *chatRun, sessionID string, cfg ProviderPrefs, apiKey, contextText string) {
	defer func() {
		c.mu.Lock()
		delete(c.runs, sessionID)
		c.mu.Unlock()
		run.mu.Lock()
		aborted := run.aborted || ctx.Err() != nil
		run.mu.Unlock()
		c.send(ChatStreamEvent{Kind: "settled", SessionID: sessionID, Aborted: aborted})
	}()

	history := c.history(sessionID)
	history = append(history, LLMMessage{Role: "user", Text: contextText})
	maxRounds := c.app.prefs.MaxToolRounds()
	system := SystemPrompt
	if root := c.app.workspace.Root(); root != "" {
		system += "\n\n当前项目根：" + root
	}
	depList := c.app.depsList()
	if len(depList) > 0 {
		system += "\n\n可用依赖源（本地代码库，用 list_deps 查看详情；get_symbols/read_scope 的 path 用 " +
			"dep:<依赖名>/<相对路径> 读取，行号与引用格式同项目文件，但引用时保留 dep: 前缀）：" +
			depNamesSummary(depList)
	}

	for round := 0; round < maxRounds; round++ {
		if ctx.Err() != nil {
			run.mu.Lock()
			run.aborted = true
			run.mu.Unlock()
			return
		}
		var text, thinking strings.Builder
		result, err := c.engine.Stream(ctx, cfg, apiKey, system, history, codetool.Specs(), StreamCallbacks{
			OnText: func(delta string) {
				text.WriteString(delta)
				c.send(ChatStreamEvent{Kind: "text_delta", SessionID: sessionID, Delta: delta})
			},
			OnThinking: func(delta string) {
				thinking.WriteString(delta)
				c.send(ChatStreamEvent{Kind: "thinking_delta", SessionID: sessionID, Delta: delta})
			},
		})
		if err != nil {
			if ctx.Err() != nil {
				run.mu.Lock()
				run.aborted = true
				run.mu.Unlock()
				return
			}
			c.send(ChatStreamEvent{Kind: "error", SessionID: sessionID, Message: err.Error()})
			return
		}

		calls := result.ToolCalls
		usage := result.Usage
		assistant := LLMMessage{Role: "assistant", Text: text.String(), Thinking: thinking.String(), ToolCalls: calls}
		history = append(history, assistant)
		_ = c.logs.append(sessionID, sessionEntry{
			ID: entryID(sessionID, "a"), Role: "assistant",
			Content: text.String(), Thinking: thinking.String(),
			ToolCalls: toReplayCalls(calls), Model: cfg.Model, Usage: &usage,
		})
		if result.Truncated {
			c.send(ChatStreamEvent{
				Kind: "error", SessionID: sessionID,
				Message: "模型输出达到最大 Token 上限，回答已被截断。请在 设置 → 模型 中调大「最大输出 Token」后重试。",
			})
			return
		}
		if len(calls) == 0 {
			queued := run.drain()
			if len(queued) == 0 {
				return
			}
			for _, message := range queued {
				c.recordUser(sessionID, message)
				history = append(history, LLMMessage{Role: "user", Text: message})
			}
			continue
		}
		for _, call := range calls {
			c.send(ChatStreamEvent{Kind: "tool_start", SessionID: sessionID, ToolName: call.Name})
			args := map[string]any{}
			if strings.TrimSpace(call.Arguments) != "" {
				_ = json.Unmarshal([]byte(call.Arguments), &args)
			}
			result, isError := codetool.Run(codetool.Env{
				Index:  c.app.index,
				Root:   c.app.workspace.Root(),
				Deps:   depList,
				DepIdx: c.app.depIndex,
			}, call.Name, args)
			c.send(ChatStreamEvent{Kind: "tool_end", SessionID: sessionID, ToolName: call.Name, OK: !isError})
			history = append(history, LLMMessage{
				Role: "tool", Text: result, ToolResultID: call.ID,
				ToolResultName: call.Name, ToolResultIsError: isError,
			})
			_ = c.logs.append(sessionID, sessionEntry{
				ID: entryID(sessionID, "t"), Role: "toolResult",
				Content: result, ToolName: call.Name, ToolCallID: call.ID, IsError: isError,
			})
		}
		queued := run.drain()
		for _, message := range queued {
			c.recordUser(sessionID, message)
			history = append(history, LLMMessage{Role: "user", Text: message})
		}
	}
	c.send(ChatStreamEvent{
		Kind: "error", SessionID: sessionID,
		Message: fmt.Sprintf("工具调用轮次已达上限（%d 轮），请缩小问题范围后重试。", maxRounds),
	})
}

// depsList returns the merged dependency sources for the current project.
func (c *Chat) depsList() []deps.Dependency {
	return c.app.depsList()
}

// depNamesSummary renders dependency names for the system prompt.
func depNamesSummary(depList []deps.Dependency) string {
	names := make([]string, 0, len(depList))
	for _, dep := range depList {
		names = append(names, dep.Name)
	}
	return strings.Join(names, "、") + "。"
}

func (c *Chat) recordUser(sessionID, message string) {
	c.store.addMessage(chatMessage{
		ID: entryID(sessionID, "u"), SessionID: sessionID, Role: "user",
		Content: message, CreatedAt: nowMillis(),
	})
	_ = c.logs.append(sessionID, sessionEntry{
		ID: entryID(sessionID, "u"), Role: "user", Content: message,
	})
}

// history rebuilds multi-turn context from the transcript (turn count is limited,
// starting at a user message).
func (c *Chat) history(sessionID string) []LLMMessage {
	entries := c.logs.read(sessionID)
	out := make([]LLMMessage, 0, len(entries))
	for _, entry := range entries {
		switch entry.Role {
		case "user":
			out = append(out, LLMMessage{Role: "user", Text: entry.Content})
		case "assistant":
			out = append(out, LLMMessage{
				Role: "assistant", Text: entry.Content, Thinking: entry.Thinking,
				ToolCalls: fromReplayCalls(entry.ToolCalls),
			})
		case "toolResult":
			out = append(out, LLMMessage{
				Role: "tool", Text: entry.Content, ToolResultID: entry.ToolCallID,
				ToolResultName: entry.ToolName, ToolResultIsError: entry.IsError,
			})
		}
	}
	if len(out) > maxHistoryTurns {
		start := len(out) - maxHistoryTurns
		for start < len(out) && out[start].Role != "user" {
			start++
		}
		out = out[start:]
	}
	return out
}

// SaveAssistant persists an answer snapshot when the stream ends (called by the renderer).
func (c *Chat) SaveAssistant(sessionID, content string) {
	if strings.TrimSpace(content) == "" {
		return
	}
	c.store.addMessage(chatMessage{
		ID: entryID(sessionID, "a"), SessionID: sessionID, Role: "assistant",
		Content: content, CreatedAt: nowMillis(),
	})
}

// Steer queues a follow-up instruction during generation (applies after the current tool round).
func (c *Chat) Steer(ctx context.Context, sessionID, message string) (string, error) {
	if strings.TrimSpace(message) == "" {
		return "", errors.New("消息不能为空")
	}
	c.mu.Lock()
	run := c.runs[sessionID]
	c.mu.Unlock()
	if run == nil {
		// No generation in progress: treat this as a follow-up note for the next question.
		return "handled", nil
	}
	run.enqueue(message)
	return "queued", nil
}

func (c *Chat) Abort(ctx context.Context, sessionID string) error {
	c.mu.Lock()
	run := c.runs[sessionID]
	c.mu.Unlock()
	if run == nil {
		return nil
	}
	run.mu.Lock()
	run.aborted = true
	if run.cancel != nil {
		run.cancel()
	}
	run.mu.Unlock()
	return nil
}

// ListSessions returns the session list for the current project.
func (c *Chat) ListSessions() []SessionMeta {
	return c.store.listSessions(c.workspace())
}

// DeleteSession removes a session from the current project (index + JSONL transcript).
func (c *Chat) DeleteSession(sessionID string) error {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return errors.New("会话不存在")
	}
	workspaceID := c.workspace()
	session := c.store.getSession(sessionID)
	if session == nil {
		return errors.New("会话不存在")
	}
	if session.WorkspaceID != workspaceID {
		return errors.New("不能删除其他项目的会话")
	}
	c.mu.Lock()
	run := c.runs[sessionID]
	if c.currentSess == sessionID {
		c.currentSess = ""
	}
	c.mu.Unlock()
	if run != nil {
		run.mu.Lock()
		run.aborted = true
		if run.cancel != nil {
			run.cancel()
		}
		run.mu.Unlock()
	}
	c.store.deleteSession(sessionID)
	return c.logs.remove(sessionID)
}

// ListMessages returns the question/answer index for a session.
func (c *Chat) ListMessages(sessionID string) []StoredMessage {
	messages := c.store.listMessages(sessionID)
	out := make([]StoredMessage, 0, len(messages))
	for _, message := range messages {
		out = append(out, StoredMessage{
			ID: message.ID, Role: message.Role, Content: message.Content,
			ScopeJSON: message.ScopeJSON, CreatedAt: message.CreatedAt,
		})
	}
	return out
}

// Replay replays a session: prefers the JSONL transcript, falling back to the index when missing.
func (c *Chat) Replay(sessionID string) SessionReplay {
	session := c.store.getSession(sessionID)
	title := "会话"
	var createdAt int64
	if session != nil {
		if session.Title != "" {
			title = session.Title
		}
		createdAt = session.CreatedAt
	}
	entries := c.logs.read(sessionID)
	stored := c.store.listMessages(sessionID)
	// The transcript stores message text; the index keeps the ask scope. Attach scopes to
	// transcript user entries by order so old transcripts regain their code anchors too.
	scopes := make([]*string, 0, len(stored))
	for _, message := range stored {
		if message.Role == "user" {
			scopes = append(scopes, message.ScopeJSON)
		}
	}
	scopeIndex := 0
	fileEnds := map[string]int{}
	if len(entries) > 0 {
		messages := make([]ReplayMessage, 0, len(entries))
		usage := &ReplayUsage{}
		for _, entry := range entries {
			role := entry.Role
			var scope *string
			if role == "user" && scopeIndex < len(scopes) {
				scope = c.scopeWithFileRange(scopes[scopeIndex], fileEnds)
				scopeIndex++
			}
			message := ReplayMessage{
				ID: entry.ID, Role: role, Content: entry.Content, Thinking: entry.Thinking,
				ToolCalls: entry.ToolCalls, ToolName: entry.ToolName, IsError: entry.IsError,
				Model: entry.Model, ScopeJSON: scope, Timestamp: entry.Timestamp,
			}
			if entry.Usage != nil {
				usage.Input += float64(entry.Usage.Input)
				usage.Output += float64(entry.Usage.Output)
				usage.Total += float64(entry.Usage.Input + entry.Usage.Output)
			}
			messages = append(messages, message)
		}
		return SessionReplay{
			SessionID: sessionID, Title: title, CreatedAt: createdAt,
			Messages: messages, Usage: usage,
		}
	}
	messages := make([]ReplayMessage, 0, len(stored))
	for _, message := range stored {
		role := "assistant"
		if message.Role == "user" {
			role = "user"
		}
		messages = append(messages, ReplayMessage{
			ID: message.ID, Role: role, Content: message.Content,
			ScopeJSON: c.scopeWithFileRange(message.ScopeJSON, fileEnds), Timestamp: message.CreatedAt,
		})
	}
	return SessionReplay{SessionID: sessionID, Title: title, Messages: messages, FromIndex: true}
}

// Close aborts all generations and flushes the session index to disk.
func (c *Chat) Close() {
	c.mu.Lock()
	runs := c.runs
	c.runs = map[string]*chatRun{}
	c.mu.Unlock()
	for _, run := range runs {
		run.mu.Lock()
		run.aborted = true
		if run.cancel != nil {
			run.cancel()
		}
		run.mu.Unlock()
	}
	c.store.close()
}

// scopeWithFileRange fills the line range of whole-file scopes, so replayed history shows
// and jumps to the same range as the live conversation. Reads are cached per path.
func (c *Chat) scopeWithFileRange(scope *string, cache map[string]int) *string {
	if scope == nil {
		return nil
	}
	var parsed AskScope
	if json.Unmarshal([]byte(*scope), &parsed) != nil ||
		parsed.Type != "file" || parsed.Path == "" || parsed.Range != nil {
		return scope
	}
	end, ok := cache[parsed.Path]
	if !ok {
		doc, err := c.app.workspace.ReadFile(parsed.Path)
		if err != nil {
			return scope
		}
		end = len(strings.Split(doc.Text, "\n")) - 1
		if end < 0 {
			end = 0
		}
		cache[parsed.Path] = end
	}
	parsed.Range = &Range{Start: Position{Line: 0}, End: Position{Line: end}}
	data, err := json.Marshal(parsed)
	if err != nil {
		return scope
	}
	text := string(data)
	return &text
}

func scopeJSON(scope AskScope) *string {
	data, err := json.Marshal(scope)
	if err != nil {
		return nil
	}
	text := string(data)
	return &text
}

func toReplayCalls(calls []LLMToolCall) []ReplayToolCall {
	out := make([]ReplayToolCall, 0, len(calls))
	for _, call := range calls {
		out = append(out, ReplayToolCall{ID: call.ID, Name: call.Name, Arguments: call.Arguments})
	}
	return out
}

func fromReplayCalls(calls []ReplayToolCall) []LLMToolCall {
	out := make([]LLMToolCall, 0, len(calls))
	for _, call := range calls {
		out = append(out, LLMToolCall{ID: call.ID, Name: call.Name, Arguments: call.Arguments})
	}
	return out
}

func entryID(sessionID, kind string) string {
	return sessionID + "-" + kind + "-" + strconv.FormatInt(time.Now().UnixNano(), 36)
}
