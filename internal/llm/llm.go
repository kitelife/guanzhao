package llm

// Native Go LLM client: Anthropic Messages API and OpenAI-compatible Chat Completions,
// with streaming parsing of text/thinking/tool calls. The app no longer depends on
// external pi/Node.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"dev.guanzhao.app/internal/model"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/netproxy"
)

// ToolSpec declares a function tool (JSON Schema).
type ToolSpec struct {
	Name        string
	Description string
	Schema      map[string]any
}

// LLMToolCall is a single tool call issued by the model.
type LLMToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// LLMUsage is the token usage of a request.
type LLMUsage struct {
	Input  int `json:"input"`
	Output int `json:"output"`
}

// LLMMessage is a provider-neutral chat message:
// user / assistant (may carry tool calls) / tool (tool result).
type LLMMessage struct {
	Role string
	Text string
	// Thinking is the model's reasoning content (never sent back to the model; archived/shown only).
	Thinking  string
	ToolCalls []LLMToolCall

	ToolResultID      string
	ToolResultName    string
	ToolResultIsError bool
}

// StreamCallbacks receives incremental text and thinking.
type StreamCallbacks struct {
	OnText     func(delta string)
	OnThinking func(delta string)
}

// StreamResult is the outcome of a completed stream. Truncated is true when the
// provider stopped because the output token limit was reached.
type StreamResult struct {
	ToolCalls  []LLMToolCall
	Usage      LLMUsage
	Truncated  bool
	StopReason string
}

// defaultAnthropicMaxTokens is used when the user has not configured an output limit.
const defaultAnthropicMaxTokens = 8192

// LLMEngine is a thin HTTP client wrapper.
type LLMEngine struct {
	client *http.Client
}

// NewEngine creates the engine (reuses the system proxy).
func NewEngine() *LLMEngine {
	transport := netproxy.Transport()
	transport.TLSHandshakeTimeout = 15 * time.Second
	return &LLMEngine{client: &http.Client{Transport: transport}}
}

func (e *LLMEngine) Stream(
	ctx context.Context,
	cfg model.ProviderPrefs,
	apiKey, system string,
	messages []LLMMessage,
	tools []ToolSpec,
	cb StreamCallbacks,
) (StreamResult, error) {
	if strings.TrimSpace(cfg.Model) == "" {
		return StreamResult{}, errors.New("尚未配置模型：请在设置页填写模型并保存")
	}
	kind := strings.ToLower(strings.TrimSpace(cfg.Kind))
	if kind == "" {
		kind = "anthropic"
	}
	if kind == "openai" {
		return e.streamOpenAI(ctx, cfg, apiKey, system, messages, tools, cb)
	}
	return e.streamAnthropic(ctx, cfg, apiKey, system, messages, tools, cb)
}

// ---------------------------------------------------------------- Anthropic

func anthropicURL(endpoint string) string {
	base := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if base == "" {
		base = "https://api.anthropic.com"
	}
	if strings.HasSuffix(base, "/v1/messages") {
		return base
	}
	if strings.HasSuffix(base, "/v1") {
		return base + "/messages"
	}
	return base + "/v1/messages"
}

func anthropicMessages(messages []LLMMessage) []map[string]any {
	out := []map[string]any{}
	appendBlocks := func(role string, blocks []map[string]any) {
		if len(blocks) == 0 {
			return
		}
		if len(out) > 0 && out[len(out)-1]["role"] == role {
			prev, _ := out[len(out)-1]["content"].([]map[string]any)
			out[len(out)-1]["content"] = append(prev, blocks...)
			return
		}
		out = append(out, map[string]any{"role": role, "content": blocks})
	}
	for _, message := range messages {
		switch message.Role {
		case "user":
			if strings.TrimSpace(message.Text) == "" {
				continue
			}
			appendBlocks("user", []map[string]any{{"type": "text", "text": message.Text}})
		case "assistant":
			blocks := []map[string]any{}
			if strings.TrimSpace(message.Text) != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": message.Text})
			}
			for _, call := range message.ToolCalls {
				input := map[string]any{}
				if strings.TrimSpace(call.Arguments) != "" {
					_ = json.Unmarshal([]byte(call.Arguments), &input)
				}
				blocks = append(blocks, map[string]any{
					"type": "tool_use", "id": call.ID, "name": call.Name, "input": input,
				})
			}
			appendBlocks("assistant", blocks)
		case "tool":
			appendBlocks("user", []map[string]any{{
				"type": "tool_result", "tool_use_id": message.ToolResultID,
				"content": message.Text, "is_error": message.ToolResultIsError,
			}})
		}
	}
	return out
}

type anthropicEvent struct {
	Type    string `json:"type"`
	Index   int    `json:"index"`
	Message *struct {
		Usage struct {
			InputTokens  int `json:"input_tokens"`
			OutputTokens int `json:"output_tokens"`
		} `json:"usage"`
	} `json:"message"`
	ContentBlock *struct {
		Type string `json:"type"`
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"content_block"`
	Delta *struct {
		Type        string `json:"type"`
		Text        string `json:"text"`
		Thinking    string `json:"thinking"`
		PartialJSON string `json:"partial_json"`
		StopReason  string `json:"stop_reason"`
	} `json:"delta"`
	Usage *struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

type pendingTool struct {
	id   string
	name string
	args strings.Builder
}

func (e *LLMEngine) streamAnthropic(
	ctx context.Context,
	cfg model.ProviderPrefs,
	apiKey, system string,
	messages []LLMMessage,
	tools []ToolSpec,
	cb StreamCallbacks,
) (StreamResult, error) {
	maxTokens := cfg.MaxTokens
	if maxTokens <= 0 {
		maxTokens = defaultAnthropicMaxTokens
	}
	payload := map[string]any{
		"model":      cfg.Model,
		"max_tokens": maxTokens,
		"stream":     true,
		"system":     system,
		"messages":   anthropicMessages(messages),
	}
	if len(tools) > 0 {
		specs := make([]map[string]any, 0, len(tools))
		for _, tool := range tools {
			specs = append(specs, map[string]any{
				"name": tool.Name, "description": tool.Description, "input_schema": tool.Schema,
			})
		}
		payload["tools"] = specs
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return StreamResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, anthropicURL(cfg.Endpoint), bytes.NewReader(body))
	if err != nil {
		return StreamResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("anthropic-version", "2023-06-01")
	if apiKey != "" {
		req.Header.Set("x-api-key", apiKey)
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return StreamResult{}, ctx.Err()
		}
		return StreamResult{}, fmt.Errorf("请求 Anthropic 失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return StreamResult{}, providerHTTPError("Anthropic", resp)
	}

	usage := LLMUsage{}
	pending := map[int]*pendingTool{}
	stopReason := ""
	err = readSSE(resp.Body, func(data []byte) error {
		var event anthropicEvent
		if json.Unmarshal(data, &event) != nil {
			return nil
		}
		switch event.Type {
		case "message_start":
			if event.Message != nil {
				usage.Input += event.Message.Usage.InputTokens
				usage.Output += event.Message.Usage.OutputTokens
			}
		case "content_block_start":
			if event.ContentBlock != nil && event.ContentBlock.Type == "tool_use" {
				pending[event.Index] = &pendingTool{id: event.ContentBlock.ID, name: event.ContentBlock.Name}
			}
		case "content_block_delta":
			if event.Delta == nil {
				return nil
			}
			switch event.Delta.Type {
			case "text_delta":
				if event.Delta.Text != "" && cb.OnText != nil {
					cb.OnText(event.Delta.Text)
				}
			case "thinking_delta":
				if event.Delta.Thinking != "" && cb.OnThinking != nil {
					cb.OnThinking(event.Delta.Thinking)
				}
			case "input_json_delta":
				if tool := pending[event.Index]; tool != nil {
					tool.args.WriteString(event.Delta.PartialJSON)
				}
			}
		case "message_delta":
			if event.Delta != nil && event.Delta.StopReason != "" {
				stopReason = event.Delta.StopReason
			}
			if event.Usage != nil {
				if event.Usage.OutputTokens > 0 {
					usage.Output = event.Usage.OutputTokens
				}
				if event.Usage.InputTokens > 0 {
					usage.Input = event.Usage.InputTokens
				}
			}
		case "error":
			if event.Error != nil {
				return errors.New(event.Error.Message)
			}
		}
		return nil
	})
	if err != nil {
		if ctx.Err() != nil {
			return StreamResult{Usage: usage}, ctx.Err()
		}
		return StreamResult{Usage: usage}, err
	}
	return StreamResult{
		ToolCalls:  finalizeToolCalls(pending),
		Usage:      usage,
		Truncated:  stopReason == "max_tokens",
		StopReason: stopReason,
	}, nil
}

// ---------------------------------------------------------------- OpenAI compatible

func openAIChatURL(endpoint string) string {
	base := strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if base == "" {
		base = "https://api.openai.com/v1"
	}
	if strings.HasSuffix(base, "/chat/completions") {
		return base
	}
	if strings.HasSuffix(base, "/v1") {
		return base + "/chat/completions"
	}
	return base + "/v1/chat/completions"
}

func openAIMessages(system string, messages []LLMMessage) []map[string]any {
	out := []map[string]any{}
	if strings.TrimSpace(system) != "" {
		out = append(out, map[string]any{"role": "system", "content": system})
	}
	for _, message := range messages {
		switch message.Role {
		case "user":
			if strings.TrimSpace(message.Text) == "" {
				continue
			}
			out = append(out, map[string]any{"role": "user", "content": message.Text})
		case "assistant":
			entry := map[string]any{"role": "assistant"}
			if strings.TrimSpace(message.Text) != "" {
				entry["content"] = message.Text
			} else if len(message.ToolCalls) == 0 {
				continue
			}
			if len(message.ToolCalls) > 0 {
				calls := make([]map[string]any, 0, len(message.ToolCalls))
				for _, call := range message.ToolCalls {
					args := call.Arguments
					if strings.TrimSpace(args) == "" {
						args = "{}"
					}
					calls = append(calls, map[string]any{
						"id": call.ID, "type": "function",
						"function": map[string]any{"name": call.Name, "arguments": args},
					})
				}
				entry["tool_calls"] = calls
			}
			out = append(out, entry)
		case "tool":
			out = append(out, map[string]any{
				"role": "tool", "tool_call_id": message.ToolResultID, "content": message.Text,
			})
		}
	}
	return out
}

type openAIStreamChunk struct {
	Choices []struct {
		Delta struct {
			Content          string `json:"content"`
			ReasoningContent string `json:"reasoning_content"`
			Reasoning        string `json:"reasoning"`
			ToolCalls        []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (e *LLMEngine) streamOpenAI(
	ctx context.Context,
	cfg model.ProviderPrefs,
	apiKey, system string,
	messages []LLMMessage,
	tools []ToolSpec,
	cb StreamCallbacks,
) (StreamResult, error) {
	payload := map[string]any{
		"model":    cfg.Model,
		"stream":   true,
		"messages": openAIMessages(system, messages),
	}
	if cfg.MaxTokens > 0 {
		payload["max_tokens"] = cfg.MaxTokens
	}
	if len(tools) > 0 {
		specs := make([]map[string]any, 0, len(tools))
		for _, tool := range tools {
			specs = append(specs, map[string]any{
				"type": "function",
				"function": map[string]any{
					"name": tool.Name, "description": tool.Description, "parameters": tool.Schema,
				},
			})
		}
		payload["tools"] = specs
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return StreamResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, openAIChatURL(cfg.Endpoint), bytes.NewReader(body))
	if err != nil {
		return StreamResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+apiKey)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return StreamResult{}, ctx.Err()
		}
		return StreamResult{}, fmt.Errorf("请求模型端点失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return StreamResult{}, providerHTTPError("模型端点", resp)
	}

	usage := LLMUsage{}
	pending := map[int]*pendingTool{}
	finishReason := ""
	err = readSSE(resp.Body, func(data []byte) error {
		if strings.TrimSpace(string(data)) == "[DONE]" {
			return errSSEDone
		}
		var chunk openAIStreamChunk
		if json.Unmarshal(data, &chunk) != nil {
			return nil
		}
		if chunk.Error != nil {
			return errors.New(chunk.Error.Message)
		}
		if chunk.Usage != nil {
			usage.Input = chunk.Usage.PromptTokens
			usage.Output = chunk.Usage.CompletionTokens
		}
		for _, choice := range chunk.Choices {
			if choice.FinishReason != "" {
				finishReason = choice.FinishReason
			}
			delta := choice.Delta
			if delta.Content != "" && cb.OnText != nil {
				cb.OnText(delta.Content)
			}
			reasoning := delta.ReasoningContent
			if reasoning == "" {
				reasoning = delta.Reasoning
			}
			if reasoning != "" && cb.OnThinking != nil {
				cb.OnThinking(reasoning)
			}
			for _, call := range delta.ToolCalls {
				tool := pending[call.Index]
				if tool == nil {
					tool = &pendingTool{}
					pending[call.Index] = tool
				}
				if call.ID != "" {
					tool.id = call.ID
				}
				if call.Function.Name != "" {
					tool.name = call.Function.Name
				}
				tool.args.WriteString(call.Function.Arguments)
			}
		}
		return nil
	})
	if errors.Is(err, errSSEDone) {
		err = nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return StreamResult{Usage: usage}, ctx.Err()
		}
		return StreamResult{Usage: usage}, err
	}
	return StreamResult{
		ToolCalls:  finalizeToolCalls(pending),
		Usage:      usage,
		Truncated:  finishReason == "length",
		StopReason: finishReason,
	}, nil
}

// ---------------------------------------------------------------- Tools and SSE

func finalizeToolCalls(pending map[int]*pendingTool) []LLMToolCall {
	indexes := make([]int, 0, len(pending))
	for index := range pending {
		indexes = append(indexes, index)
	}
	sort.Ints(indexes)
	out := make([]LLMToolCall, 0, len(indexes))
	for _, index := range indexes {
		tool := pending[index]
		if tool.name == "" {
			continue
		}
		id := tool.id
		if id == "" {
			id = "call_" + strconv.Itoa(index+1)
		}
		args := strings.TrimSpace(tool.args.String())
		if args == "" {
			args = "{}"
		}
		out = append(out, LLMToolCall{ID: id, Name: tool.name, Arguments: args})
	}
	return out
}

var errSSEDone = errors.New("sse done")

// readSSE reads data lines from a text/event-stream; errSSEDone means the stream ended normally.
func readSSE(r io.Reader, handle func(data []byte) error) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64<<10), 4<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" {
			continue
		}
		if err := handle([]byte(data)); err != nil {
			return err
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("读取响应流失败：%w", err)
	}
	return nil
}

func providerHTTPError(label string, resp *http.Response) error {
	detail, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
	var parsed struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(detail, &parsed) == nil && parsed.Error.Message != "" {
		return fmt.Errorf("%s 错误（%s）：%s", label, resp.Status, parsed.Error.Message)
	}
	text := strings.TrimSpace(string(detail))
	if len(text) > 400 {
		text = text[:400] + "…"
	}
	return fmt.Errorf("%s 错误（%s）：%s", label, resp.Status, text)
}

// RunProviderTest sends a minimal request to validate the config (success on the first delta).
func RunProviderTest(cfg model.ProviderPrefs, apiKey string) model.TestResult {
	if strings.TrimSpace(cfg.Model) == "" {
		return model.TestResult{OK: false, Message: "请先填写模型"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	engine := NewEngine()
	received := false
	streamCtx, stop := context.WithCancel(ctx)
	defer stop()
	_, err := engine.Stream(streamCtx, cfg, apiKey, "You are a connectivity test.",
		[]LLMMessage{{Role: "user", Text: "Reply with the single word: pong"}}, nil,
		StreamCallbacks{OnText: func(string) {
			if !received {
				received = true
				stop()
			}
		}})
	if err != nil && !errors.Is(err, context.Canceled) {
		return model.TestResult{OK: false, Message: err.Error()}
	}
	if !received {
		return model.TestResult{OK: false, Message: "端点已响应，但没有收到文本增量"}
	}
	return model.TestResult{OK: true, Message: "连接成功，模型可用"}
}
