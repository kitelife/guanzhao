package app

import (
	"context"
	"dev.guanzhao.app/desktop/internal/fonts"
	"dev.guanzhao.app/desktop/internal/index"
	"dev.guanzhao.app/desktop/internal/lsp"
	"dev.guanzhao.app/desktop/internal/notes"
	"dev.guanzhao.app/desktop/internal/prefs"
	"dev.guanzhao.app/desktop/internal/workspace"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/egoist/mygo"

	"dev.guanzhao.app/desktop/internal/embedlocal"
)

var (
	chatEvent           = mygo.NewEvent[ChatStreamEvent]("chat:event")
	indexProgressEvent  = mygo.NewEvent[IndexProgress]("index:progress")
	lspDiagnosticsEvent = mygo.NewEvent[string]("lsp:diagnostics")
	notesChangedEvent   = mygo.NewEvent[bool]("notes:changed")
	openProjectEvent    = mygo.NewEvent[bool]("project:open")
)

// App wires up all services and the window.
type App struct {
	userData   string
	workspace  *Workspace
	notes      *Notes
	prefs      *Preferences
	index      *Index
	embedLocal *embedlocal.Manager
	chat       *Chat
	lsp        *Lsp
	settings   *Settings
	fonts      *Fonts

	mu      sync.Mutex
	win     *mygo.Window
	embedMu sync.Mutex
}

// New creates the app (call before App.Run; must not touch APIs that require the event loop).
func New() *App {
	userData, _ := mygo.App.Path(mygo.PathUserData)
	a := &App{userData: userData}
	a.workspace = workspace.New()
	a.notes = notes.New(func() { _ = notesChangedEvent.Broadcast(true) })
	a.prefs = prefs.New(userData)
	a.index = index.New(a.workspace)
	a.lsp = lsp.New()
	a.settings = &Settings{app: a}
	a.fonts = fonts.New()

	a.chat = NewChat(a, newChatStore(userData), newSessionLog(filepath.Join(userData, "sessions")))
	a.chat.SetEmitter(func(event ChatStreamEvent) { _ = chatEvent.Broadcast(event) })
	a.lsp.SetEmitter(func(path string) { _ = lspDiagnosticsEvent.Broadcast(path) })

	prefs, apiKey := a.prefs.Embedding()
	a.configureEmbedLocal(prefs)
	a.index.SetEmbedder(activeEmbedder(a, prefs, apiKey))
	a.workspace.SetOnOpen(a.onWorkspaceOpened)
	return a
}

// embeddingManager returns the current managed-local runtime owner (may be nil after shutdown).
func (a *App) embeddingManager() *embedlocal.Manager {
	a.embedMu.Lock()
	defer a.embedMu.Unlock()
	return a.embedLocal
}

// configureEmbedLocal rebuilds the manager so path/manifest changes take effect.
// The previous manager is closed, which also stops any running sidecar.
func (a *App) configureEmbedLocal(prefs EmbeddingPrefs) {
	manager := embedlocal.New(embedlocal.Options{
		DataDir:      filepath.Join(a.userData, "components", "embedding"),
		ManifestPath: prefs.ManifestPath,
		RuntimePath:  prefs.RuntimePath,
		ModelPath:    prefs.ModelPath,
	})
	a.embedMu.Lock()
	old := a.embedLocal
	a.embedLocal = manager
	a.embedMu.Unlock()
	if old != nil {
		old.Close()
	}
}

func (a *App) onWorkspaceOpened(root string) {
	a.notes.Attach(root)
	a.lsp.SetRoot(root)
	a.chat.SetWorkspace(context.Background(), root, filepath.Join(a.userData, "index"))
	go a.index.Attach(context.Background(), a.userData, a.emitIndexProgress)
}

func (a *App) emitIndexProgress(progress IndexProgress) {
	_ = indexProgressEvent.Broadcast(progress)
}

func (a *App) rebuildVectors() {
	a.index.RebuildVectors(a.emitIndexProgress)
}

// Start is the App.WhenReady callback: creates the window, installs the menu,
// and hooks up the lifecycle.
func (a *App) Start() {
	mygo.Theme.SetSource(themeSource(a.prefs.Theme()))
	a.createWindow()
	a.installMenu()
	a.installLifecycle()
}

// themeSource makes the system window appearance (title bar/menu) follow the app theme.
func themeSource(theme string) mygo.ThemeSource {
	if theme == ThemeDark {
		return mygo.ThemeDark
	}
	return mygo.ThemeLight
}

func (a *App) createWindow() {
	background := "#f6f7f9"
	if a.prefs.Theme() == ThemeDark {
		background = "#111418"
	}
	a.mu.Lock()
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:           "观照 · 代码辅助阅读",
		URL:             "/",
		Width:           1440,
		Height:          900,
		MinWidth:        960,
		MinHeight:       600,
		StateKey:        "main",
		BackgroundColor: background,
		Hidden:          true,
	})
	a.win = win
	a.mu.Unlock()
	win.OnReadyToShow(win.Show)
}

func (a *App) installMenu() {
	mygo.App.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Label: "文件", Submenu: []*mygo.MenuItem{
			{Label: "打开项目…", Accelerator: "CmdOrCtrl+O", Click: func(*mygo.MenuItem, *mygo.Window) {
				_ = openProjectEvent.Broadcast(true)
			}},
			mygo.Separator(),
			{Role: mygo.RoleClose},
		}},
		{Role: mygo.RoleEditMenu},
		{Label: "视图", Submenu: []*mygo.MenuItem{
			{Role: mygo.RoleReload},
			{Role: mygo.RoleForceReload},
			{Role: mygo.RoleToggleDevTools},
			mygo.Separator(),
			{Role: mygo.RoleResetZoom},
			{Role: mygo.RoleZoomIn},
			{Role: mygo.RoleZoomOut},
			mygo.Separator(),
			{Role: mygo.RoleToggleFullScreen},
		}},
		{Role: mygo.RoleWindowMenu},
	}))
}

var lifecycleOnce sync.Once

func (a *App) installLifecycle() {
	lifecycleOnce.Do(a.registerLifecycle)
}

func (a *App) registerLifecycle() {
	mygo.App.OnWindowAllClosed(func() {
		if runtime.GOOS != "darwin" {
			mygo.App.Quit()
		}
	})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if hasVisibleWindows {
			return
		}
		a.mu.Lock()
		win := a.win
		a.mu.Unlock()
		if win != nil && !win.IsDestroyed() {
			win.Show()
			win.Focus()
			return
		}
		a.createWindow()
	})
	mygo.App.OnQuit(func() {
		a.shutdown()
	})
}

func (a *App) shutdown() {
	a.embedMu.Lock()
	manager := a.embedLocal
	a.embedLocal = nil
	a.embedMu.Unlock()
	if manager != nil {
		manager.Close()
	}
	a.index.Close()
	a.chat.Close()
	a.lsp.Close()
}
