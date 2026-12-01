package lsp

import (
	"bufio"
	"context"
	"crypto/sha1"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/symbols"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	lspRequestTimeout = 10 * time.Second
	lspInitTimeout    = 20 * time.Second
	lspIdleTimeout    = 10 * time.Minute
)

// lspMessage is a JSON-RPC message (shared by requests, responses, and notifications).
type lspMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      *int            `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type lspConn struct {
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	mu       sync.Mutex
	nextID   int
	dead     bool
	pend     map[int]chan lspMessage
	onNotify func(method string, params json.RawMessage)
}

func newLSPConn(cmd *exec.Cmd) (*lspConn, error) {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	conn := &lspConn{cmd: cmd, stdin: stdin, pend: map[int]chan lspMessage{}}
	go conn.readLoop(stdout)
	return conn, nil
}

func (c *lspConn) readLoop(r io.Reader) {
	reader := bufio.NewReaderSize(r, 1<<20)
	for {
		length := 0
		for {
			line, err := reader.ReadString('\n')
			if err != nil {
				c.markDead()
				return
			}
			line = strings.TrimRight(line, "\r\n")
			if line == "" {
				break
			}
			if strings.HasPrefix(strings.ToLower(line), "content-length:") {
				if n, err := strconv.Atoi(strings.TrimSpace(line[len("content-length:"):])); err == nil {
					length = n
				}
			}
		}
		if length <= 0 {
			continue
		}
		payload := make([]byte, length)
		if _, err := io.ReadFull(reader, payload); err != nil {
			c.markDead()
			return
		}
		var msg lspMessage
		if json.Unmarshal(payload, &msg) != nil {
			continue
		}
		if msg.ID != nil && msg.Method != "" {
			// A server-initiated request (e.g. window/workDoneProgress/create).
			// Request and response IDs are separate namespaces, so it must not be
			// matched against our pending requests. Every JSON-RPC request needs a
			// reply, so answer with a null result rather than leaving the server
			// waiting.
			_ = c.write(map[string]any{"jsonrpc": "2.0", "id": *msg.ID, "result": nil})
			continue
		}
		if msg.ID != nil {
			c.mu.Lock()
			ch := c.pend[*msg.ID]
			delete(c.pend, *msg.ID)
			c.mu.Unlock()
			if ch != nil {
				ch <- msg
			}
			continue
		}
		if msg.Method != "" && c.onNotify != nil {
			c.onNotify(msg.Method, msg.Params)
		}
	}
}

func (c *lspConn) markDead() {
	c.mu.Lock()
	c.dead = true
	pend := c.pend
	c.pend = map[int]chan lspMessage{}
	c.mu.Unlock()
	for _, ch := range pend {
		ch <- lspMessage{Error: &struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		}{Message: "LSP 会话已断开"}}
	}
}

func (c *lspConn) isDead() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.dead
}

func (c *lspConn) write(msg map[string]any) error {
	c.mu.Lock()
	if c.dead {
		c.mu.Unlock()
		return errors.New("LSP 会话已断开")
	}
	c.mu.Unlock()
	body, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, err := fmt.Fprintf(c.stdin, "Content-Length: %d\r\n\r\n", len(body)); err != nil {
		return err
	}
	_, err = c.stdin.Write(body)
	return err
}

func (c *lspConn) request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	c.nextID++
	id := c.nextID
	ch := make(chan lspMessage, 1)
	c.pend[id] = ch
	c.mu.Unlock()
	if err := c.write(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		return nil, err
	}
	timer := time.NewTimer(lspRequestTimeout)
	defer timer.Stop()
	select {
	case msg := <-ch:
		if msg.Error != nil {
			return nil, errors.New(msg.Error.Message)
		}
		return msg.Result, nil
	case <-timer.C:
		return nil, fmt.Errorf("LSP %s 超时", method)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *lspConn) notify(method string, params any) error {
	return c.write(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
}

func (c *lspConn) close() {
	_ = c.stdin.Close()
	if c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
}

// lspSession is the session for a single language server process. One server
// may serve several languages (C and C++ share clice or clangd), so the session
// is keyed by the resolved server config rather than by language.
type lspSession struct {
	mu       sync.Mutex
	key      string
	conn     *lspConn
	root     string
	settled  bool
	opened   map[string]openedDoc
	lastUsed time.Time
}

type openedDoc struct {
	version int
	digest  string
}

func pathToURI(abs string) string {
	p := filepath.ToSlash(abs)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p}
	return u.String()
}

func uriToPath(uri string) string {
	u, err := url.Parse(uri)
	if err != nil {
		return strings.TrimPrefix(uri, "file://")
	}
	return filepath.FromSlash(u.Path)
}

func (s *lspSession) ensureOpen(relPath, text string) string {
	abs := filepath.Join(s.root, filepath.FromSlash(relPath))
	uri := pathToURI(abs)
	sum := sha1.Sum([]byte(text))
	digest := hex.EncodeToString(sum[:])
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, ok := s.opened[uri]
	if !ok {
		_ = s.conn.notify("textDocument/didOpen", map[string]any{
			"textDocument": map[string]any{"uri": uri, "languageId": symbols.LanguageIDByPath(relPath), "version": 1, "text": text},
		})
		s.opened[uri] = openedDoc{version: 1, digest: digest}
		return uri
	}
	if doc.digest == digest {
		return uri
	}
	doc.version++
	s.opened[uri] = doc
	_ = s.conn.notify("textDocument/didChange", map[string]any{
		"textDocument":   map[string]any{"uri": uri, "version": doc.version},
		"contentChanges": []map[string]any{{"text": text}},
	})
	return uri
}

func (s *lspSession) isOpen(relPath string) bool {
	uri := pathToURI(filepath.Join(s.root, filepath.FromSlash(relPath)))
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.opened[uri]
	return ok
}

// closeDoc sends didClose and forgets the document. It reports whether the document was
// actually open, so callers do not notify the server about files it never saw.
func (s *lspSession) closeDoc(relPath string) bool {
	uri := pathToURI(filepath.Join(s.root, filepath.FromSlash(relPath)))
	s.mu.Lock()
	_, ok := s.opened[uri]
	if ok {
		delete(s.opened, uri)
	}
	s.mu.Unlock()
	if ok {
		_ = s.conn.notify("textDocument/didClose", map[string]any{
			"textDocument": map[string]any{"uri": uri},
		})
	}
	return ok
}

func (s *lspSession) settleDelay() {
	s.mu.Lock()
	if s.settled {
		s.mu.Unlock()
		return
	}
	s.settled = true
	s.mu.Unlock()
	// Servers such as tsserver scan the workspace asynchronously after startup
	// to build the module graph.
	time.Sleep(1200 * time.Millisecond)
}

func (s *lspSession) hover(ctx context.Context, relPath, text string, pos model.Position) (*model.HoverInfo, error) {
	s.settleDelay()
	uri := s.ensureOpen(relPath, text)
	raw, err := s.conn.request(ctx, "textDocument/hover", map[string]any{
		"textDocument": map[string]any{"uri": uri},
		"position":     map[string]any{"line": pos.Line, "character": pos.Column},
	})
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return nil, err
	}
	var result struct {
		Contents json.RawMessage `json:"contents"`
		Range    *rawRange       `json:"range"`
	}
	if json.Unmarshal(raw, &result) != nil {
		return nil, nil
	}
	contents := decodeHoverContents(result.Contents)
	if contents == "" {
		return nil, nil
	}
	info := &model.HoverInfo{Contents: contents}
	if result.Range != nil {
		converted := result.Range.toRange()
		info.Range = &converted
	}
	return info, nil
}

func decodeHoverContents(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text
	}
	var marked struct {
		Kind  string `json:"kind"`
		Value string `json:"value"`
	}
	if json.Unmarshal(raw, &marked) == nil && marked.Value != "" {
		return marked.Value
	}
	var parts []struct {
		Value string `json:"value"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		out := make([]string, 0, len(parts))
		for _, part := range parts {
			if part.Value != "" {
				out = append(out, part.Value)
			}
		}
		return strings.Join(out, "\n\n")
	}
	return ""
}

type rawPosition struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}

type rawRange struct {
	Start rawPosition `json:"start"`
	End   rawPosition `json:"end"`
}

func (r rawRange) toRange() model.Range {
	return model.Range{
		Start: model.Position{Line: r.Start.Line, Column: r.Start.Character},
		End:   model.Position{Line: r.End.Line, Column: r.End.Character},
	}
}

func (s *lspSession) locations(ctx context.Context, method, relPath, text string, pos model.Position, extra map[string]any) ([]model.LocationRef, error) {
	s.settleDelay()
	uri := s.ensureOpen(relPath, text)
	params := map[string]any{
		"textDocument": map[string]any{"uri": uri},
		"position":     map[string]any{"line": pos.Line, "character": pos.Column},
	}
	for key, value := range extra {
		params[key] = value
	}
	raw, err := s.conn.request(ctx, method, params)
	if err != nil {
		return nil, err
	}
	return s.normalizeLocations(raw), nil
}

func (s *lspSession) normalizeLocations(raw json.RawMessage) []model.LocationRef {
	if len(raw) == 0 || string(raw) == "null" {
		return []model.LocationRef{}
	}
	var items []struct {
		URI                  string    `json:"uri"`
		Range                *rawRange `json:"range"`
		TargetURI            string    `json:"targetUri"`
		TargetSelectionRange *rawRange `json:"targetSelectionRange"`
	}
	if json.Unmarshal(raw, &items) != nil {
		var single struct {
			URI                  string    `json:"uri"`
			Range                *rawRange `json:"range"`
			TargetURI            string    `json:"targetUri"`
			TargetSelectionRange *rawRange `json:"targetSelectionRange"`
		}
		if json.Unmarshal(raw, &single) != nil {
			return []model.LocationRef{}
		}
		items = append(items, single)
	}
	out := make([]model.LocationRef, 0, len(items))
	for _, item := range items {
		uri := item.URI
		if uri == "" {
			uri = item.TargetURI
		}
		rng := item.Range
		if rng == nil {
			rng = item.TargetSelectionRange
		}
		if uri == "" || rng == nil {
			continue
		}
		abs := uriToPath(uri)
		rel, err := filepath.Rel(s.root, abs)
		if err != nil || strings.HasPrefix(rel, "..") {
			continue
		}
		out = append(out, model.LocationRef{Path: filepath.ToSlash(rel), Range: rng.toRange()})
	}
	return out
}

func (s *lspSession) initialize(ctx context.Context) error {
	abs := s.root
	params := map[string]any{
		"processId": nil,
		"rootUri":   pathToURI(abs),
		"workspaceFolders": []map[string]any{{
			"uri": pathToURI(abs), "name": filepath.Base(abs),
		}},
		"capabilities": map[string]any{
			"textDocument": map[string]any{
				"hover":              map[string]any{"contentFormat": []string{"markdown", "plaintext"}},
				"definition":         map[string]any{"linkSupport": true},
				"implementation":     map[string]any{"linkSupport": true},
				"references":         map[string]any{},
				"documentSymbol":     map[string]any{"hierarchicalDocumentSymbolSupport": true},
				"synchronization":    map[string]any{},
				"publishDiagnostics": map[string]any{"relatedInformation": true, "versionSupport": false},
			},
			"workspace": map[string]any{"workspaceFolders": true},
		},
	}
	initCtx, cancel := context.WithTimeout(ctx, lspInitTimeout)
	defer cancel()
	if _, err := s.conn.request(initCtx, "initialize", params); err != nil {
		return err
	}
	return s.conn.notify("initialized", map[string]any{})
}

type lspFailure struct {
	count       int
	nextAttempt time.Time
}

// Lsp manages language server lifecycles and request routing; failures always degrade gracefully.
type Lsp struct {
	mu          sync.Mutex
	root        string
	sessions    map[string]*lspSession
	starting    map[string]chan struct{}
	failures    map[string]lspFailure
	diagnostics map[string][]model.DiagnosticInfo
	emit        func(path string)
	disposed    bool
	overrides   map[string]symbols.LspConfig
	janitorOnce sync.Once
}

func New() *Lsp {
	return &Lsp{
		sessions: map[string]*lspSession{}, starting: map[string]chan struct{}{},
		failures:    map[string]lspFailure{},
		diagnostics: map[string][]model.DiagnosticInfo{}, overrides: map[string]symbols.LspConfig{},
	}
}

// SetEmitter injects the sink for diagnostic change events.
func (l *Lsp) SetEmitter(emit func(path string)) {
	l.mu.Lock()
	l.emit = emit
	l.mu.Unlock()
}

// SetRoot switches the project root (destroys existing sessions, keeps diagnostic subscriptions).
func (l *Lsp) SetRoot(root string) {
	l.mu.Lock()
	if root == l.root {
		l.mu.Unlock()
		return
	}
	l.root = root
	sessions := l.sessions
	l.sessions = map[string]*lspSession{}
	l.failures = map[string]lspFailure{}
	l.diagnostics = map[string][]model.DiagnosticInfo{}
	l.mu.Unlock()
	for _, session := range sessions {
		session.conn.close()
	}
}

func (l *Lsp) ensureSession(ctx context.Context, relPath string) (*lspSession, error) {
	entry := symbols.LanguageByPath(relPath)
	if entry == nil || len(entry.LSP) == 0 {
		return nil, nil
	}
	l.janitorOnce.Do(func() { go l.janitor() })
	// Fast path: a live session (including a fallback server) serves this
	// language already, so no PATH probing is needed.
	if session := l.sessionFor(entry); session != nil {
		l.mu.Lock()
		session.lastUsed = time.Now()
		l.mu.Unlock()
		return session, nil
	}
	for _, config := range l.candidates(entry) {
		session, err := l.ensureServer(ctx, config)
		if err != nil {
			return nil, err
		}
		if session != nil {
			return session, nil
		}
	}
	return nil, nil
}

// candidates returns the server configs to try for an entry, in preference
// order. A user override replaces the built-in list; otherwise only servers
// installed on PATH are returned.
func (l *Lsp) candidates(entry *symbols.LanguageEntry) []symbols.LspConfig {
	l.mu.Lock()
	override, hasOverride := l.overrides[entry.ID]
	l.mu.Unlock()
	if hasOverride {
		return []symbols.LspConfig{override}
	}
	return entry.AvailableLSP(exec.LookPath)
}

// ensureServer returns the live session for one server config, starting it when
// needed. A nil session with a nil error means startup failed or is cooling
// down, so the caller may try the next candidate.
func (l *Lsp) ensureServer(ctx context.Context, config symbols.LspConfig) (*lspSession, error) {
	key := config.Key()
	for {
		l.mu.Lock()
		if existing := l.sessions[key]; existing != nil && !existing.conn.isDead() {
			existing.lastUsed = time.Now()
			l.mu.Unlock()
			return existing, nil
		}
		if wait, ok := l.starting[key]; ok {
			l.mu.Unlock()
			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		if failure, ok := l.failures[key]; ok && time.Now().Before(failure.nextAttempt) {
			l.mu.Unlock()
			return nil, nil
		}
		root := l.root
		if root == "" {
			l.mu.Unlock()
			return nil, nil
		}
		startGate := make(chan struct{})
		l.starting[key] = startGate
		l.mu.Unlock()

		session, err := l.startServer(ctx, config, key, root)

		l.mu.Lock()
		if l.starting[key] == startGate {
			delete(l.starting, key)
			close(startGate)
		}
		if err != nil || session == nil {
			l.recordFailureLocked(key)
		} else {
			l.sessions[key] = session
			delete(l.failures, key)
		}
		l.mu.Unlock()
		if err != nil && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return session, nil
	}
}

func (l *Lsp) startServer(ctx context.Context, config symbols.LspConfig, key, root string) (*lspSession, error) {
	binary, err := exec.LookPath(config.Command)
	if err != nil {
		return nil, err
	}
	args := append([]string(nil), config.Args...)
	cmd := exec.Command(binary, args...)
	cmd.Dir = root
	conn, err := newLSPConn(cmd)
	if err != nil {
		return nil, err
	}
	session := &lspSession{key: key, conn: conn, root: root, opened: map[string]openedDoc{}, lastUsed: time.Now()}
	conn.onNotify = func(method string, params json.RawMessage) {
		l.handleNotification(session, method, params)
	}
	if err := session.initialize(ctx); err != nil {
		conn.close()
		return nil, err
	}
	return session, nil
}

// sessionFor returns the live session serving a language entry, if any. It
// checks every candidate, so a fallback server found at runtime is used even
// when the preferred one is installed but failed to start.
func (l *Lsp) sessionFor(entry *symbols.LanguageEntry) *lspSession {
	l.mu.Lock()
	configs := entry.LSP
	if override, ok := l.overrides[entry.ID]; ok {
		configs = []symbols.LspConfig{override}
	}
	l.mu.Unlock()
	for _, config := range configs {
		l.mu.Lock()
		session := l.sessions[config.Key()]
		l.mu.Unlock()
		if session != nil && !session.conn.isDead() {
			return session
		}
	}
	return nil
}

func (l *Lsp) handleNotification(session *lspSession, method string, params json.RawMessage) {
	if method != "textDocument/publishDiagnostics" {
		return
	}
	var payload struct {
		URI         string `json:"uri"`
		Diagnostics []struct {
			Range    rawRange `json:"range"`
			Severity int      `json:"severity"`
			Message  string   `json:"message"`
			Source   string   `json:"source"`
			Code     any      `json:"code"`
		} `json:"diagnostics"`
	}
	if json.Unmarshal(params, &payload) != nil {
		return
	}
	abs := uriToPath(payload.URI)
	rel, err := filepath.Rel(session.root, abs)
	if err != nil || strings.HasPrefix(rel, "..") {
		return
	}
	relPath := filepath.ToSlash(rel)
	list := make([]model.DiagnosticInfo, 0, len(payload.Diagnostics))
	for _, diag := range payload.Diagnostics {
		severity := diag.Severity
		if severity == 0 {
			severity = 1
		}
		code := ""
		if diag.Code != nil {
			code = fmt.Sprint(diag.Code)
		}
		list = append(list, model.DiagnosticInfo{
			Path: relPath, Range: diag.Range.toRange(), Severity: severity,
			Message: diag.Message, Source: diag.Source, Code: code,
		})
	}
	l.mu.Lock()
	// A late publish from a server belonging to the previous project must not leak
	// diagnostics (with old relative paths) into the new project's index.
	if l.sessions[session.key] != session {
		l.mu.Unlock()
		return
	}
	l.diagnostics[relPath] = list
	emit := l.emit
	l.mu.Unlock()
	if emit != nil {
		emit(relPath)
	}
}

// recordFailureLocked backs off a server that failed to start. The caller must
// hold l.mu.
func (l *Lsp) recordFailureLocked(key string) {
	failure := l.failures[key]
	failure.count++
	backoff := time.Second * time.Duration(1<<minInt(failure.count-1, 4))
	if failure.count >= 3 {
		backoff = 5 * time.Minute
	}
	failure.nextAttempt = time.Now().Add(backoff)
	l.failures[key] = failure
}

// Hover returns hover info; returns nil when unavailable.
func (l *Lsp) Hover(ctx context.Context, relPath string, pos model.Position) (*model.HoverInfo, error) {
	session, err := l.ensureSession(ctx, relPath)
	if err != nil || session == nil {
		return nil, nil
	}
	doc, err := fileForLSP(relPath, session.root)
	if err != nil {
		return nil, nil
	}
	return session.hover(ctx, relPath, doc, pos)
}

func (l *Lsp) Definition(ctx context.Context, relPath string, pos model.Position) ([]model.LocationRef, error) {
	session, err := l.ensureSession(ctx, relPath)
	if err != nil || session == nil {
		return []model.LocationRef{}, nil
	}
	doc, err := fileForLSP(relPath, session.root)
	if err != nil {
		return []model.LocationRef{}, nil
	}
	refs, err := session.locations(ctx, "textDocument/definition", relPath, doc, pos, nil)
	if err != nil {
		return []model.LocationRef{}, nil
	}
	// Self-hop retry: if every result points inside the source file (an alias hop such as an import
	// binding), the module graph is not ready yet; retry once after a short wait.
	selfHopOnly := len(refs) > 0
	for _, ref := range refs {
		if ref.Path != relPath || (ref.Range.Start.Line == pos.Line && ref.Range.Start.Column == pos.Column) {
			selfHopOnly = false
			break
		}
	}
	if selfHopOnly {
		select {
		case <-ctx.Done():
		case <-time.After(800 * time.Millisecond):
		}
		if retry, err2 := session.locations(ctx, "textDocument/definition", relPath, doc, pos, nil); err2 == nil && len(retry) > 0 {
			return retry, nil
		}
	}
	return refs, nil
}

// Implementation resolves interface/abstract declarations to their concrete
// implementations. Servers that do not support textDocument/implementation report
// an error, which degrades to an empty result.
func (l *Lsp) Implementation(ctx context.Context, relPath string, pos model.Position) ([]model.LocationRef, error) {
	session, err := l.ensureSession(ctx, relPath)
	if err != nil || session == nil {
		return []model.LocationRef{}, nil
	}
	doc, err := fileForLSP(relPath, session.root)
	if err != nil {
		return []model.LocationRef{}, nil
	}
	refs, err := session.locations(ctx, "textDocument/implementation", relPath, doc, pos, nil)
	if err != nil {
		return []model.LocationRef{}, nil
	}
	return refs, nil
}

func (l *Lsp) References(ctx context.Context, relPath string, pos model.Position) ([]model.LocationRef, error) {
	session, err := l.ensureSession(ctx, relPath)
	if err != nil || session == nil {
		return []model.LocationRef{}, nil
	}
	doc, err := fileForLSP(relPath, session.root)
	if err != nil {
		return []model.LocationRef{}, nil
	}
	refs, err := session.locations(ctx, "textDocument/references", relPath, doc, pos, map[string]any{
		"context": map[string]any{"includeDeclaration": true},
	})
	if err != nil {
		return []model.LocationRef{}, nil
	}
	return refs, nil
}

// DidChange pushes the latest on-disk text to an already-running server for a document
// the user has open. It never starts a server: files the language service has not seen
// yet are opened lazily by the next hover/definition request.
func (l *Lsp) DidChange(relPath string) {
	entry := symbols.LanguageByPath(relPath)
	if entry == nil {
		return
	}
	session := l.sessionFor(entry)
	if session == nil || !session.isOpen(relPath) {
		return
	}
	text, err := fileForLSP(relPath, session.root)
	if err != nil {
		return
	}
	session.ensureOpen(relPath, text)
}

// Forget closes a document in the language server and drops its cached diagnostics.
func (l *Lsp) Forget(relPath string) {
	entry := symbols.LanguageByPath(relPath)
	var session *lspSession
	if entry != nil {
		session = l.sessionFor(entry)
	}
	l.mu.Lock()
	root := l.root
	l.mu.Unlock()
	if session != nil {
		session.closeDoc(relPath)
	}
	l.mu.Lock()
	// The project may have switched while the event was in flight; its diagnostics
	// belong to a different root and must not be deleted.
	if root != l.root {
		l.mu.Unlock()
		return
	}
	_, had := l.diagnostics[relPath]
	delete(l.diagnostics, relPath)
	emit := l.emit
	l.mu.Unlock()
	if had && emit != nil {
		emit(relPath)
	}
}

func (l *Lsp) Diagnostics(relPath string) []model.DiagnosticInfo {
	l.mu.Lock()
	defer l.mu.Unlock()
	if list, ok := l.diagnostics[relPath]; ok {
		return list
	}
	return []model.DiagnosticInfo{}
}

func (l *Lsp) AllDiagnostics() []model.DiagnosticInfo {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []model.DiagnosticInfo{}
	for _, list := range l.diagnostics {
		out = append(out, list...)
	}
	return out
}

// Status returns the languages with a live server (used by the settings page).
func (l *Lsp) Status() map[string]bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := map[string]bool{}
	for i := range symbols.Languages {
		entry := &symbols.Languages[i]
		if len(entry.LSP) == 0 {
			continue
		}
		configs := entry.LSP
		if override, ok := l.overrides[entry.ID]; ok {
			configs = []symbols.LspConfig{override}
		}
		for _, config := range configs {
			if session := l.sessions[config.Key()]; session != nil && !session.conn.isDead() {
				out[entry.ID] = true
				break
			}
		}
	}
	return out
}

func (l *Lsp) Close() {
	l.mu.Lock()
	l.disposed = true
	sessions := l.sessions
	l.sessions = map[string]*lspSession{}
	l.mu.Unlock()
	for _, session := range sessions {
		session.conn.close()
	}
}

// janitor reclaims idle language servers (no requests for 10 minutes).
func (l *Lsp) janitor() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		l.mu.Lock()
		if l.disposed {
			l.mu.Unlock()
			return
		}
		idle := []*lspSession{}
		for id, session := range l.sessions {
			if time.Since(session.lastUsed) > lspIdleTimeout {
				idle = append(idle, session)
				delete(l.sessions, id)
			}
		}
		l.mu.Unlock()
		for _, session := range idle {
			session.conn.close()
		}
	}
}

func fileForLSP(relPath, root string) (string, error) {
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(relPath)))
	if err != nil {
		return "", err
	}
	return string(data), nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
