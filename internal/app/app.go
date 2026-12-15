package app

import (
	"context"
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/fonts"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/lsp"
	"dev.guanzhao.app/internal/notes"
	"dev.guanzhao.app/internal/prefs"
	"dev.guanzhao.app/internal/reading"
	"dev.guanzhao.app/internal/workspace"
	_ "embed"
	"log"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/egoist/mygo"

	"dev.guanzhao.app/internal/embedlocal"
)

//go:embed assets/tray.png
var trayIcon []byte

var (
	chatEvent             = mygo.NewEvent[ChatStreamEvent]("chat:event")
	indexProgressEvent    = mygo.NewEvent[IndexProgress]("index:progress")
	lspDiagnosticsEvent   = mygo.NewEvent[string]("lsp:diagnostics")
	notesChangedEvent     = mygo.NewEvent[bool]("notes:changed")
	openProjectEvent      = mygo.NewEvent[bool]("project:open")
	workspaceChangedEvent = mygo.NewEvent[WorkspaceChanges]("workspace:changed")
	terminalChangedEvent  = mygo.NewEvent[TerminalStatus]("terminal:changed")
	depsTrustEvent        = mygo.NewEvent[DepsTrustRequest]("deps:trust")
)

// App wires up all services and the window.
type App struct {
	userData   string
	workspace  *Workspace
	notes      *Notes
	reading    *reading.Store
	prefs      *Preferences
	index      *Index
	deps       *deps.Store
	depIndex   *deps.IndexManager
	embedLocal *embedlocal.Manager
	chat       *Chat
	lsp        *Lsp
	settings   *Settings
	fonts      *Fonts
	terminal   *TerminalService

	mu      sync.Mutex
	win     *mygo.Window
	tray    *mygo.Tray
	embedMu sync.Mutex
	watchMu sync.Mutex
	// watchCancel stops the active project's file watcher when switching projects.
	watchCancel context.CancelFunc
	// quitting is set when a quit starts, so window close hides instead of
	// blocks the quit. Main thread only.
	quitting bool
}

// New creates the app (call before App.Run; must not touch APIs that require the event loop).
func New() *App {
	userData, _ := mygo.App.Path(mygo.PathUserData)
	a := &App{userData: userData}
	a.workspace = workspace.New()
	a.notes = notes.New(func() { _ = notesChangedEvent.Broadcast(true) })
	a.reading = reading.New(userData)
	a.prefs = prefs.New(userData)
	a.deps = deps.NewStore(userData, a.prefs.Dependencies)
	a.depIndex = deps.NewIndexManager(userData)
	a.depIndex.SetProgress(a.emitDepIndexProgress)
	a.index = index.New(a.workspace)
	a.lsp = lsp.New()
	a.settings = &Settings{app: a}
	a.fonts = fonts.New()
	a.terminal = newTerminalService(a)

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
	a.stopWorkspaceWatch()
	a.notes.Attach(root)
	a.lsp.SetRoot(root)
	a.chat.SetWorkspace(context.Background(), root, filepath.Join(a.userData, "index"))
	a.index.Attach(context.Background(), a.userData, a.emitIndexProgress)
	a.startWorkspaceWatch(root)
	a.terminal.SyncWorkspace(root)
	a.checkDepsTrust(root)
}

// depsList returns the merged dependency sources for the current project.
func (a *App) depsList() []deps.Dependency {
	if a.deps == nil {
		return nil
	}
	return a.deps.Resolve(a.workspace.Root())
}

// warmDepIndexes lazily attaches lexical indexes for the current project's
// configured dependency sources so the first search does not pay the build
// cost. Inferred module-cache sources stay lazy (a go.mod can list dozens of
// modules; they index on first search instead).
func (a *App) warmDepIndexes() {
	configured := make([]deps.Dependency, 0, len(a.depsList()))
	for _, dep := range a.depsList() {
		if dep.Scope != "gomod" {
			configured = append(configured, dep)
		}
	}
	a.depIndex.Warm(configured)
}

// emitDepIndexProgress forwards dependency index progress with a "dep:<name>"
// source so the renderer can tell it apart from project indexing.
func (a *App) emitDepIndexProgress(depPath string, progress IndexProgress) {
	progress.Source = "dep:" + filepath.Base(depPath)
	for _, dep := range a.depsList() {
		if dep.Path == depPath {
			progress.Source = "dep:" + dep.Name
			break
		}
	}
	a.emitIndexProgress(progress)
}

// checkDepsTrust asks the renderer to confirm an unconfirmed project deps.json.
func (a *App) checkDepsTrust(root string) {
	if a.deps == nil {
		return
	}
	view := a.deps.ProjectView(root)
	if view.NeedsTrust {
		_ = depsTrustEvent.Broadcast(DepsTrustRequest{RootPath: root, Deps: view.Deps})
	}
}

func (a *App) startWorkspaceWatch(root string) {
	ctx, cancel := context.WithCancel(context.Background())
	a.watchMu.Lock()
	a.watchCancel = cancel
	a.watchMu.Unlock()
	go func() {
		stop, err := a.workspace.Watch(ctx, func(changes []FileChange) {
			a.handleFileChanges(root, changes)
		})
		if err != nil {
			if ctx.Err() == nil {
				log.Printf("文件监听启动失败: %v", err)
			}
			cancel()
			return
		}
		<-ctx.Done()
		stop()
	}()
}

func (a *App) stopWorkspaceWatch() {
	a.watchMu.Lock()
	cancel := a.watchCancel
	a.watchCancel = nil
	a.watchMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// handleFileChanges fans one watcher batch out to LSP, the index, and the renderer.
func (a *App) handleFileChanges(root string, changes []FileChange) {
	if len(changes) == 0 || a.workspace.Root() != root {
		return
	}
	indexPaths := make([]string, 0, len(changes)*2)
	for _, change := range changes {
		switch change.Op {
		case "remove":
			a.lsp.Forget(change.Path)
			indexPaths = append(indexPaths, change.Path)
		case "rename":
			a.lsp.Forget(change.OldPath)
			a.lsp.DidChange(change.Path)
			indexPaths = append(indexPaths, change.OldPath, change.Path)
		default:
			a.lsp.DidChange(change.Path)
			indexPaths = append(indexPaths, change.Path)
		}
	}
	a.index.NotifyChanged(indexPaths)
	_ = workspaceChangedEvent.Broadcast(WorkspaceChanges{RootPath: root, Changes: changes})
}

func (a *App) emitIndexProgress(progress IndexProgress) {
	_ = indexProgressEvent.Broadcast(progress)
}

func (a *App) rebuildVectors() {
	a.index.RebuildVectors(a.emitIndexProgress)
}

// Start is the App.WhenReady callback: creates the window, installs the menu
// and the menu bar icon, and hooks up the lifecycle.
func (a *App) Start() {
	mygo.Theme.SetSource(themeSource(a.prefs.Theme()))
	a.createWindow()
	a.installMenu()
	a.installTray()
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
		// Draw our own title bar while keeping the native window controls.
		TitleBarStyle: mygo.TitleBarHiddenInset,
		// Center the traffic lights in the 44px top bar.
		TrafficLightPosition: &mygo.Point{X: 18, Y: 15},
	})
	a.win = win
	a.mu.Unlock()
	win.OnReadyToShow(win.Show)
	win.OnClose(func(e *mygo.CloseEvent) {
		// Without a tray icon there is no way back to a hidden window.
		if a.quitting || a.tray == nil {
			return
		}
		e.PreventDefault()
		win.Hide()
	})
}

func (a *App) emitTerminalStatus(status TerminalStatus) {
	_ = terminalChangedEvent.Broadcast(status)
}

// showMainWindow brings the window back from the menu bar icon or the Dock.
func (a *App) showMainWindow() {
	a.mu.Lock()
	win := a.win
	a.mu.Unlock()
	if win == nil || win.IsDestroyed() {
		a.createWindow()
		return
	}
	win.Show()
	win.Focus()
}

func (a *App) installTray() {
	tray, err := mygo.NewTray(mygo.TrayOptions{
		ID:             "guanzhao",
		Icon:           trayIcon,
		IconIsTemplate: true,
		ToolTip:        "观照 · 代码辅助阅读",
	})
	if err != nil {
		log.Println("tray:", err)
		return
	}
	a.tray = tray
	tray.OnClick(a.showMainWindow)
	tray.OnRightClick(func() {
		tray.SetMenu(mygo.NewMenu([]*mygo.MenuItem{
			{Label: "显示观照", Click: func(*mygo.MenuItem, *mygo.Window) { a.showMainWindow() }},
			mygo.Separator(),
			{Label: "退出观照", Role: mygo.RoleQuit},
		}))
		tray.PopUpMenu()
		tray.SetMenu(nil)
	})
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
			{Label: "终端", Accelerator: "CmdOrCtrl+`", Click: func(*mygo.MenuItem, *mygo.Window) {
				_, _ = a.terminal.Toggle(context.Background())
			}},
			mygo.Separator(),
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
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) {
		a.quitting = true
	})
	mygo.App.OnWindowAllClosed(func() {
		// Fall back to quitting when the menu bar icon is unavailable.
		if a.tray == nil && runtime.GOOS != "darwin" {
			mygo.App.Quit()
		}
	})
	mygo.App.OnActivate(func(bool) {
		a.showMainWindow()
	})
	mygo.App.OnQuit(func() {
		if a.tray != nil {
			a.tray.Destroy()
			a.tray = nil
		}
		a.shutdown()
	})
}

func (a *App) shutdown() {
	a.stopWorkspaceWatch()
	a.terminal.CloseAll()
	a.embedMu.Lock()
	manager := a.embedLocal
	a.embedLocal = nil
	a.embedMu.Unlock()
	if manager != nil {
		manager.Close()
	}
	a.index.Close()
	a.depIndex.Close()
	a.chat.Close()
	a.lsp.Close()
}
