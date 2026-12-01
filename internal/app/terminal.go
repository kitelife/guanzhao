package app

// Integrated terminal: one headless mygo terminal per project, whose screen
// and scrollback are mirrored into an xterm.js pane in the page. Keeping the
// terminal inside the WebView means the layout, focus, modals and window
// resizing are those of the page, not those of a second native window.

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"sync"

	"github.com/egoist/mygo/plugins/terminal"
)

// TerminalService keeps a terminal and its mirror per project root.
type TerminalService struct {
	app *App

	mu          sync.Mutex
	sessions    map[string]*terminalSession
	open        bool
	panelHeight int
}

type terminalSession struct {
	term   *terminal.Terminal
	mirror *terminal.Mirror
	// reset makes the next frame start the renderer over.
	reset bool
}

func newTerminalService(app *App) *TerminalService {
	return &TerminalService{
		app:         app,
		sessions:    map[string]*terminalSession{},
		panelHeight: app.prefs.TerminalPanelHeight(),
	}
}

// Status returns the panel state for the renderer.
func (s *TerminalService) Status() TerminalStatus {
	root := s.app.workspace.Root()
	s.mu.Lock()
	open := s.open
	sess := s.sessions[root]
	height := s.panelHeight
	s.mu.Unlock()
	running := false
	if sess != nil {
		select {
		case <-sess.term.Done():
		default:
			running = true
		}
	}
	return TerminalStatus{Open: open, RootPath: root, Running: running, PanelHeight: height}
}

// Toggle opens the panel for the active project, or closes it.
func (s *TerminalService) Toggle(ctx context.Context) (TerminalStatus, error) {
	s.mu.Lock()
	open := s.open
	s.mu.Unlock()
	if open {
		return s.Close(ctx)
	}
	return s.Open(ctx)
}

// Open shows the panel, starting the active project's shell when needed.
func (s *TerminalService) Open(ctx context.Context) (TerminalStatus, error) {
	root := strings.TrimSpace(s.app.workspace.Root())
	if root == "" {
		return s.Status(), errors.New("请先打开项目")
	}
	if _, err := s.ensure(root, true, false); err != nil {
		return s.Status(), err
	}
	s.mu.Lock()
	s.open = true
	s.mu.Unlock()
	s.app.emitTerminalStatus(s.Status())
	return s.Status(), nil
}

// Close hides the panel; its shells keep running.
func (s *TerminalService) Close(ctx context.Context) (TerminalStatus, error) {
	s.mu.Lock()
	s.open = false
	height := s.panelHeight
	s.mu.Unlock()
	_ = s.app.prefs.SetTerminalPanelHeight(height)
	s.app.emitTerminalStatus(s.Status())
	return s.Status(), nil
}

// Restart starts the active project's shell over.
func (s *TerminalService) Restart(ctx context.Context) (TerminalStatus, error) {
	root := strings.TrimSpace(s.app.workspace.Root())
	if root == "" {
		return s.Status(), errors.New("请先打开项目")
	}
	if _, err := s.ensure(root, true, true); err != nil {
		return s.Status(), err
	}
	s.mu.Lock()
	s.open = true
	s.mu.Unlock()
	s.app.emitTerminalStatus(s.Status())
	return s.Status(), nil
}

// Dispose closes a project's terminal, when its project tab closes.
func (s *TerminalService) Dispose(root string) error {
	root = strings.TrimSpace(root)
	if root == "" {
		return nil
	}
	s.mu.Lock()
	sess := s.sessions[root]
	delete(s.sessions, root)
	if s.app.workspace.Root() == root {
		s.open = false
	}
	s.mu.Unlock()
	closeTerminalSession(sess)
	s.app.emitTerminalStatus(s.Status())
	return nil
}

// SyncWorkspace follows a project switch: an open panel reads the new
// project's terminal. The renderer keeps one xterm per project, so its
// scrollback stays.
func (s *TerminalService) SyncWorkspace(root string) {
	s.mu.Lock()
	open := s.open
	s.mu.Unlock()
	if !open || strings.TrimSpace(root) == "" {
		return
	}
	if _, err := s.ensure(root, false, false); err != nil {
		s.mu.Lock()
		s.open = false
		s.mu.Unlock()
		s.app.emitTerminalStatus(s.Status())
		return
	}
	s.app.emitTerminalStatus(s.Status())
}

// Read returns the next frame of a project's terminal.
func (s *TerminalService) Read(root string) TerminalFrame {
	root = strings.TrimSpace(root)
	s.mu.Lock()
	open := s.open
	sess := s.sessions[root]
	reset := false
	if sess != nil && sess.reset {
		sess.reset = false
		reset = true
	}
	s.mu.Unlock()
	if !open || sess == nil {
		return TerminalFrame{}
	}
	if reset {
		sess.mirror.Reset()
	}
	frame, _ := sess.mirror.Frame()
	running := false
	select {
	case <-sess.term.Done():
	default:
		running = true
	}
	return TerminalFrame{
		Data:    base64.StdEncoding.EncodeToString(frame),
		Reset:   reset,
		Running: running,
		Title:   sess.term.Title(),
	}
}

// Send writes the renderer's keyboard input to a project's shell.
func (s *TerminalService) Send(root, data string) error {
	sess, err := s.projectSession(root)
	if err != nil {
		return err
	}
	if data == "" {
		return nil
	}
	sess.term.Send([]byte(data))
	return nil
}

// Resize tells a project's terminal how many cells the renderer fits.
func (s *TerminalService) Resize(root string, cols, rows int) error {
	if cols < 2 || rows < 2 {
		return nil
	}
	sess, err := s.projectSession(root)
	if err != nil {
		return err
	}
	sess.term.Resize(cols, rows)
	return nil
}

// Reset makes the next frame start the renderer over, as when it creates a
// new xterm for a project.
func (s *TerminalService) Reset(root string) {
	root = strings.TrimSpace(root)
	s.mu.Lock()
	if sess := s.sessions[root]; sess != nil {
		sess.reset = true
	}
	s.mu.Unlock()
}

// SetPanelHeight remembers the terminal pane's height.
func (s *TerminalService) SetPanelHeight(height int) {
	s.mu.Lock()
	s.panelHeight = height
	s.mu.Unlock()
	_ = s.app.prefs.SetTerminalPanelHeight(height)
}

// CloseAll closes every project's terminal (app quit).
func (s *TerminalService) CloseAll() {
	s.mu.Lock()
	sessions := s.sessions
	s.sessions = map[string]*terminalSession{}
	s.open = false
	height := s.panelHeight
	s.mu.Unlock()
	_ = s.app.prefs.SetTerminalPanelHeight(height)
	for _, sess := range sessions {
		closeTerminalSession(sess)
	}
}

func (s *TerminalService) projectSession(root string) (*terminalSession, error) {
	root = strings.TrimSpace(root)
	s.mu.Lock()
	open := s.open
	sess := s.sessions[root]
	s.mu.Unlock()
	if !open || sess == nil {
		return nil, errors.New("终端未打开")
	}
	return sess, nil
}

// ensure returns the project's terminal. restartExited starts a new shell in
// place of one that exited (opening the panel), and force replaces a running
// one too (restart, which also drops a shell that hung).
func (s *TerminalService) ensure(root string, restartExited, force bool) (*terminalSession, error) {
	s.mu.Lock()
	existing := s.sessions[root]
	s.mu.Unlock()
	replace := existing == nil
	if existing != nil {
		if !force {
			if !restartExited {
				return existing, nil
			}
			select {
			case <-existing.term.Done():
				replace = true
			default:
				return existing, nil
			}
		} else {
			replace = true
		}
	}
	if !replace {
		return existing, nil
	}

	term, err := terminal.New(s.options(root))
	if err != nil {
		if existing != nil {
			return existing, err
		}
		return nil, err
	}
	mirror, err := term.NewMirror()
	if err != nil {
		_ = term.Close()
		if existing != nil {
			return existing, err
		}
		return nil, err
	}
	sess := &terminalSession{term: term, mirror: mirror, reset: true}
	s.mu.Lock()
	s.sessions[root] = sess
	s.mu.Unlock()
	if existing != nil {
		closeTerminalSession(existing)
	}
	return sess, nil
}

func closeTerminalSession(sess *terminalSession) {
	if sess == nil {
		return
	}
	if sess.mirror != nil {
		sess.mirror.Close()
	}
	if sess.term != nil {
		_ = sess.term.Close()
	}
}

func (s *TerminalService) options(root string) terminal.Options {
	cfg := s.app.prefs.Terminal()
	opts := terminal.Options{
		Dir:              root,
		Scrollback:       cfg.ScrollbackMB * 1024 * 1024,
		ShellIntegration: cfg.ShellIntegration,
		OnExit:           func(int) { s.shellExited() },
	}
	if fields := strings.Fields(cfg.Shell); len(fields) > 0 {
		opts.Command = fields
	}
	return opts
}

func (s *TerminalService) shellExited() {
	s.app.emitTerminalStatus(s.Status())
}
