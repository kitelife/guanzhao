package app

import (
	"context"

	"dev.guanzhao.app/internal/gitinfo"
)

// Binding layer: exposes only the APIs the renderer needs
// (internal methods do not appear in the TypeScript client).

type workspaceAPI struct{ app *App }

func (a workspaceAPI) Open(ctx context.Context, dir string) (OpenResult, error) {
	return a.app.workspace.Open(ctx, dir)
}
func (a workspaceAPI) GitInfo() (*GitRepoInfo, error) {
	info, ok := gitinfo.Info(a.app.workspace.Root())
	if !ok {
		return nil, nil
	}
	return &info, nil
}
func (a workspaceAPI) GetTree(relPath string) ([]FileNode, error) {
	return a.app.workspace.Tree(relPath)
}
func (a workspaceAPI) ReadFile(relPath string) (TextDocument, error) {
	return a.app.workspace.ReadFile(relPath)
}
func (a workspaceAPI) ListPaths(limit int) ([]string, error) {
	return a.app.workspace.ListPaths(limit)
}
func (a workspaceAPI) SearchText(
	ctx context.Context,
	dir string,
	query string,
	caseSensitive bool,
	maxResults int,
) (TextSearchResult, error) {
	return a.app.workspace.SearchText(ctx, dir, query, caseSensitive, maxResults)
}

type readingAPI struct{ app *App }

func (a readingAPI) LastProject() string { return a.app.reading.LastProject() }
func (a readingAPI) State(rootPath string) ReadingProjectState {
	return a.app.reading.Project(rootPath)
}
func (a readingAPI) Save(rootPath string, state ReadingProjectState) error {
	return a.app.reading.Save(rootPath, state)
}

type notesAPI struct{ app *App }

func (a notesAPI) List(relPath string) ([]CodeNote, error) { return a.app.notes.List(relPath) }
func (a notesAPI) Get(id string) (*CodeNote, error)        { return a.app.notes.Get(id) }
func (a notesAPI) Create(input NoteCreateInput) (CodeNote, error) {
	return a.app.notes.Create(input)
}
func (a notesAPI) Update(id string, patch NoteUpdateInput) (CodeNote, error) {
	return a.app.notes.Update(id, patch)
}
func (a notesAPI) Remove(id string) error { return a.app.notes.Remove(id) }

type chatAPI struct{ app *App }

func (a chatAPI) Ask(ctx context.Context, req AskRequest) (AskResult, error) {
	return a.app.chat.Ask(ctx, req)
}
func (a chatAPI) Steer(ctx context.Context, sessionID, message string) (string, error) {
	return a.app.chat.Steer(ctx, sessionID, message)
}
func (a chatAPI) Abort(ctx context.Context, sessionID string) error {
	return a.app.chat.Abort(ctx, sessionID)
}
func (a chatAPI) DeleteSession(sessionID string) error {
	return a.app.chat.DeleteSession(sessionID)
}
func (a chatAPI) ListSessions() []SessionMeta { return a.app.chat.ListSessions() }
func (a chatAPI) ListMessages(sessionID string) []StoredMessage {
	return a.app.chat.ListMessages(sessionID)
}
func (a chatAPI) Replay(sessionID string) SessionReplay { return a.app.chat.Replay(sessionID) }
func (a chatAPI) SaveAssistant(sessionID, content string) {
	a.app.chat.SaveAssistant(sessionID, content)
}

type terminalAPI struct{ app *App }

func (a terminalAPI) Status() TerminalStatus { return a.app.terminal.Status() }
func (a terminalAPI) Read(rootPath string) TerminalFrame {
	return a.app.terminal.Read(rootPath)
}
func (a terminalAPI) Send(rootPath, data string) error {
	return a.app.terminal.Send(rootPath, data)
}
func (a terminalAPI) Resize(rootPath string, cols, rows int) error {
	return a.app.terminal.Resize(rootPath, cols, rows)
}
func (a terminalAPI) Reset(rootPath string)     { a.app.terminal.Reset(rootPath) }
func (a terminalAPI) SetPanelHeight(height int) { a.app.terminal.SetPanelHeight(height) }
func (a terminalAPI) Toggle(ctx context.Context) (TerminalStatus, error) {
	return a.app.terminal.Toggle(ctx)
}
func (a terminalAPI) Close(ctx context.Context) (TerminalStatus, error) {
	return a.app.terminal.Close(ctx)
}
func (a terminalAPI) Restart(ctx context.Context) (TerminalStatus, error) {
	return a.app.terminal.Restart(ctx)
}
func (a terminalAPI) Dispose(rootPath string) error { return a.app.terminal.Dispose(rootPath) }

type lspAPI struct{ app *App }

func (a lspAPI) Hover(ctx context.Context, relPath string, pos Position) (*HoverInfo, error) {
	return a.app.lsp.Hover(ctx, relPath, pos)
}
func (a lspAPI) Definition(ctx context.Context, relPath string, pos Position) ([]LocationRef, error) {
	return a.app.lsp.Definition(ctx, relPath, pos)
}
func (a lspAPI) Implementation(ctx context.Context, relPath string, pos Position) ([]LocationRef, error) {
	return a.app.lsp.Implementation(ctx, relPath, pos)
}
func (a lspAPI) References(ctx context.Context, relPath string, pos Position) ([]LocationRef, error) {
	return a.app.lsp.References(ctx, relPath, pos)
}
func (a lspAPI) Diagnostics(relPath string) []DiagnosticInfo {
	return a.app.lsp.Diagnostics(relPath)
}
func (a lspAPI) AllDiagnostics() []DiagnosticInfo { return a.app.lsp.AllDiagnostics() }

type indexAPI struct{ app *App }

func (a indexAPI) Status() IndexStats { return a.app.index.Stats() }

type settingsAPI struct{ app *App }

func (a settingsAPI) Theme() string { return a.app.settings.Theme() }
func (a settingsAPI) SetTheme(ctx context.Context, theme string) (string, error) {
	return a.app.settings.SetTheme(ctx, theme)
}
func (a settingsAPI) Fonts() FontConfig { return a.app.settings.Fonts() }
func (a settingsAPI) SetFonts(patch FontConfigPatch) (FontConfig, error) {
	return a.app.settings.SetFonts(patch)
}
func (a settingsAPI) TerminalConfig() TerminalConfig { return a.app.settings.TerminalConfig() }
func (a settingsAPI) SaveTerminalConfig(patch TerminalConfigPatch) (TerminalConfig, error) {
	return a.app.settings.SaveTerminalConfig(patch)
}
func (a settingsAPI) MaxToolRounds() int { return a.app.settings.MaxToolRounds() }
func (a settingsAPI) SetMaxToolRounds(rounds int) (int, error) {
	return a.app.settings.SetMaxToolRounds(rounds)
}
func (a settingsAPI) Dependencies() []DependencyConfig {
	return a.app.settings.Dependencies()
}
func (a settingsAPI) SaveDependencies(list []DependencyConfig) ([]DependencyConfig, error) {
	return a.app.settings.SaveDependencies(list)
}
func (a settingsAPI) ProjectDeps() ProjectDepsView {
	return a.app.settings.ProjectDeps()
}
func (a settingsAPI) SaveProjectDeps(list []DependencyConfig) (ProjectDepsView, error) {
	return a.app.settings.SaveProjectDeps(list)
}
func (a settingsAPI) TrustProjectDeps(root string, trusted bool) (ProjectDepsView, error) {
	return a.app.settings.TrustProjectDeps(root, trusted)
}
func (a settingsAPI) DepIndexStats() []DepIndexStats {
	return a.app.settings.DepIndexStats()
}
func (a settingsAPI) RebuildDepIndex(name string) ([]DepIndexStats, error) {
	return a.app.settings.RebuildDepIndex(name)
}
func (a settingsAPI) LspStatus() []LspServerStatus { return a.app.settings.LspStatus() }
func (a settingsAPI) PathEnv() string              { return a.app.settings.PathEnv() }
func (a settingsAPI) InstallLsp(ctx context.Context, command string) InstallResult {
	return a.app.settings.InstallLsp(ctx, command)
}
func (a settingsAPI) ProviderConfig() ProviderConfig { return a.app.settings.ProviderConfig() }
func (a settingsAPI) SaveProviderConfig(ctx context.Context, patch ProviderConfigPatch) (ProviderConfig, error) {
	return a.app.settings.SaveProviderConfig(ctx, patch)
}
func (a settingsAPI) TestProvider(ctx context.Context, input ProviderTestInput) TestResult {
	return a.app.settings.TestProvider(ctx, input)
}
func (a settingsAPI) RebuildIndex(ctx context.Context) {
	a.app.settings.RebuildIndex(ctx)
}
func (a settingsAPI) ContextProviders() []ContextProviderInfo {
	return a.app.settings.ContextProviders()
}
func (a settingsAPI) SetContextProvider(id string, enabled bool) ([]ContextProviderInfo, error) {
	return a.app.settings.SetContextProvider(id, enabled)
}
func (a settingsAPI) EmbeddingConfig() EmbeddingConfigView {
	return a.app.settings.EmbeddingConfig()
}
func (a settingsAPI) SaveEmbeddingConfig(ctx context.Context, patch EmbeddingConfigPatch) (EmbeddingConfigView, error) {
	return a.app.settings.SaveEmbeddingConfig(ctx, patch)
}
func (a settingsAPI) TestEmbedding(ctx context.Context, input EmbeddingTestInput) EmbeddingTestResult {
	return a.app.settings.TestEmbedding(ctx, input)
}
func (a settingsAPI) RebuildEmbeddings(ctx context.Context) {
	a.app.settings.RebuildEmbeddings(ctx)
}

// Bindables returns the services to bind (names correspond to the legacy preload API).
type Bindable struct {
	Name    string
	Service any
}

func (a *App) Bindables() []Bindable {
	return []Bindable{
		{"Workspace", workspaceAPI{a}},
		{"Reading", readingAPI{a}},
		{"Notes", notesAPI{a}},
		{"Chat", chatAPI{a}},
		{"Lsp", lspAPI{a}},
		{"Index", indexAPI{a}},
		{"Terminal", terminalAPI{a}},
		{"Settings", settingsAPI{a}},
		{"Fonts", a.fonts},
	}
}
