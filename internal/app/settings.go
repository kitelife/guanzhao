package app

import (
	"context"
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/embedding"
	"dev.guanzhao.app/internal/llm"
	"dev.guanzhao.app/internal/symbols"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// providerRegistry holds display info for built-in ContextProviders
// (order matches the settings page).
var providerRegistry = []ContextProviderInfo{
	{ID: "scope-code", DisplayName: "目标代码", Description: "按作用域取目标文件/代码块/类/函数的完整代码，并附带所属符号签名。"},
	{ID: "git", DisplayName: "Git 仓库状态", Description: "注入当前分支、HEAD 提交与工作区改动状态，帮助模型确认所读代码的版本。"},
	{ID: "symbol-structure", DisplayName: "符号结构", Description: "函数提问时补充所属类签名与同类其他方法签名，帮助理解调用关系。"},
	{ID: "repo-map", DisplayName: "Repo Map", Description: "项目级提问时提供签名级项目结构摘要（引用度 + 查询聚焦排序）。"},
	{ID: "project-files", DisplayName: "项目文件树", Description: "索引尚未就绪时的项目级降级上下文：文件列表摘要。"},
	{ID: "retrieval", DisplayName: "混合检索", Description: "用问题做词法 + 向量混合检索，补充目标之外的相关代码片段。"},
	{ID: "notes", DisplayName: "阅读笔记", Description: "注入与当前作用域相关（或项目内最近）的笔记/标注。"},
}

var installCommands = map[string]string{
	"typescript-language-server": "npm i -g typescript-language-server typescript",
	"ty":                         "curl -LsSf https://astral.sh/ty/install.sh | sh",
	"pyright-langserver":         "npm i -g pyright",
	"gopls":                      "go install golang.org/x/tools/gopls@latest",
	"rust-analyzer":              "rustup component add rust-analyzer",
	"kotlin-language-server":     "npm i -g kotlin-language-server",
	"intelephense":               "npm i -g intelephense",
	"buf":                        "go install github.com/bufbuild/buf/cmd/buf@latest",
	"clice":                      "# 从 https://github.com/clice-io/clice/releases 下载 clice 二进制并加入 PATH",
}

// Settings is the settings service: language server status/installation, pi status,
// index and vector config.
type Settings struct {
	app *App
}

// LspStatus returns detection results for each language server.
func (s *Settings) LspStatus() []LspServerStatus { return lspStatusRows(s.app.lsp.Status()) }

// PathEnv returns the process PATH, after InitPathEnv has merged the login shell's
// PATH. Shown in settings so a missing server can be traced to PATH resolution.
func (s *Settings) PathEnv() string { return os.Getenv("PATH") }

// lspStatusRows groups languages by the server that will actually start, so
// C/C++ shows clice when installed and clangd otherwise; a row is active when
// any of its languages has a live session.
func lspStatusRows(running map[string]bool) []LspServerStatus {
	return lspStatusRowsWith(running, exec.LookPath)
}

func lspStatusRowsWith(running map[string]bool, lookPath symbols.LookPathFunc) []LspServerStatus {
	order := []string{}
	languageIDs := map[string][]string{}
	names := map[string][]string{}
	found := map[string]bool{}
	for _, entry := range symbols.Languages {
		if len(entry.LSP) == 0 {
			continue
		}
		config, installed := entry.ResolveLSP(lookPath)
		command := config.Command
		if _, ok := languageIDs[command]; !ok {
			order = append(order, command)
			found[command] = installed
		}
		languageIDs[command] = append(languageIDs[command], entry.ID)
		names[command] = append(names[command], entry.DisplayName)
	}
	out := make([]LspServerStatus, 0, len(order))
	for _, command := range order {
		installCmd := installCommands[command]
		active := false
		for _, id := range languageIDs[command] {
			if running[id] {
				active = true
				break
			}
		}
		out = append(out, LspServerStatus{
			LanguageID: languageIDs[command][0], DisplayName: strings.Join(names[command], " / "),
			Command: command, Found: found[command], Active: active, InstallCmd: installCmd,
			AutoInstallable: strings.HasPrefix(installCmd, "npm ") || strings.HasPrefix(installCmd, "go ") || strings.HasPrefix(installCmd, "rustup "),
		})
	}
	return out
}

// InstallLsp runs the recommended install command (120s timeout).
func (s *Settings) InstallLsp(ctx context.Context, command string) InstallResult {
	installCmd := installCommands[command]
	if installCmd == "" {
		return InstallResult{OK: false, Output: "该 server 无一键安装命令，请参照文档手动安装。"}
	}
	runCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, "sh", "-c", installCmd)
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(runCtx, "cmd", "/C", installCmd)
	}
	output, err := cmd.CombinedOutput()
	text := string(output)
	if len(text) > 8000 {
		text = text[len(text)-8000:]
	}
	manualHint := "\n\n可手动执行以下命令安装：\n" + installCmd
	if runCtx.Err() == context.DeadlineExceeded {
		return InstallResult{OK: false, Output: text + "\n（安装超时 120s，已中止）" + manualHint}
	}
	if err != nil {
		return InstallResult{OK: false, Output: strings.TrimSpace(text) + "\n" + err.Error() + manualHint}
	}
	return InstallResult{OK: true, Output: strings.TrimSpace(text)}
}

func (s *Settings) Theme() string { return s.app.prefs.Theme() }

// SetTheme saves the UI theme and updates the window background so the old color does not
// show through during the switch.
func (s *Settings) SetTheme(ctx context.Context, theme string) (string, error) {
	if err := s.app.prefs.SetTheme(theme); err != nil {
		return "", err
	}
	mygo.Theme.SetSource(themeSource(theme))
	if win := mygo.CallerWindow(ctx); win != nil {
		color := "#f6f7f9"
		if theme == ThemeDark {
			color = "#111418"
		}
		_ = win.SetBackgroundColor(color)
	}
	return theme, nil
}

func (s *Settings) Fonts() FontConfig { return s.app.prefs.Fonts() }

func (s *Settings) SetFonts(patch FontConfigPatch) (FontConfig, error) {
	if err := s.app.prefs.SetFonts(patch); err != nil {
		return FontConfig{}, err
	}
	return s.app.prefs.Fonts(), nil
}

// TerminalConfig returns the integrated terminal's configuration.
func (s *Settings) TerminalConfig() TerminalConfig { return s.app.prefs.Terminal() }

// SaveTerminalConfig stores a terminal configuration patch. The renderer
// applies font and copy-on-select to its xterm panes; shell and scrollback
// changes apply when a terminal starts.
func (s *Settings) SaveTerminalConfig(patch TerminalConfigPatch) (TerminalConfig, error) {
	if err := s.app.prefs.SetTerminal(patch); err != nil {
		return TerminalConfig{}, err
	}
	return s.app.prefs.Terminal(), nil
}

func (s *Settings) MaxToolRounds() int { return s.app.prefs.MaxToolRounds() }

func (s *Settings) SetMaxToolRounds(rounds int) (int, error) {
	if err := s.app.prefs.SetMaxToolRounds(rounds); err != nil {
		return 0, err
	}
	return s.app.prefs.MaxToolRounds(), nil
}

// Dependencies returns the app-level dependency sources.
func (s *Settings) Dependencies() []DependencyConfig {
	return s.app.prefs.Dependencies()
}

// SaveDependencies replaces the app-level dependency sources.
func (s *Settings) SaveDependencies(list []DependencyConfig) ([]DependencyConfig, error) {
	if err := s.app.prefs.SetDependencies(list); err != nil {
		return nil, err
	}
	return s.app.prefs.Dependencies(), nil
}

// ProjectDeps returns the current project's dependency configuration state
// (merged view, plus trust state of .guanzhao/deps.json).
func (s *Settings) ProjectDeps() ProjectDepsView {
	if s.app.deps == nil {
		return ProjectDepsView{Deps: []DependencyView{}}
	}
	return s.app.deps.ProjectView(s.app.workspace.Root())
}

// SaveProjectDeps writes the project's .guanzhao/deps.json and asks for trust
// confirmation when it introduces a new file.
func (s *Settings) SaveProjectDeps(list []DependencyConfig) (ProjectDepsView, error) {
	root := s.app.workspace.Root()
	if root == "" {
		return ProjectDepsView{}, errors.New("工作区未打开")
	}
	if err := deps.WriteProjectConfig(root, list); err != nil {
		return ProjectDepsView{}, err
	}
	s.app.checkDepsTrust(root)
	return s.ProjectDeps(), nil
}

// TrustProjectDeps records the user's decision for a project's deps.json.
func (s *Settings) TrustProjectDeps(root string, trusted bool) (ProjectDepsView, error) {
	if s.app.deps == nil {
		return ProjectDepsView{}, errors.New("依赖源服务未初始化")
	}
	if root == "" || root != s.app.workspace.Root() {
		return ProjectDepsView{}, errors.New("项目未打开")
	}
	if err := s.app.deps.SetTrusted(root, trusted); err != nil {
		return ProjectDepsView{}, err
	}
	return s.app.deps.ProjectView(root), nil
}

// DepIndexStats returns per-dependency lexical index stats for the settings page.
func (s *Settings) DepIndexStats() []DepIndexStats {
	out := []DepIndexStats{}
	if s.app.depIndex == nil {
		return out
	}
	for _, dep := range s.app.depsList() {
		entry := DepIndexStats{Name: dep.Name, Path: dep.Path}
		if stats, ok := s.app.depIndex.StatsOf(dep.Path); ok {
			entry.Files = stats.Files
			entry.Symbols = stats.Symbols
			entry.Chunks = stats.Chunks
			entry.Building = stats.Building
			entry.Indexed = stats.Chunks > 0
		}
		out = append(out, entry)
	}
	return out
}

// RebuildDepIndex rebuilds one dependency's lexical index (settings button).
func (s *Settings) RebuildDepIndex(name string) ([]DepIndexStats, error) {
	if s.app.depIndex == nil {
		return nil, errors.New("依赖索引服务未初始化")
	}
	for _, dep := range s.app.depsList() {
		if dep.Name != name {
			continue
		}
		if _, ok := s.app.depIndex.StatsOf(dep.Path); ok {
			s.app.depIndex.Rebuild(dep.Path)
		} else {
			_ = s.app.depIndex.IndexOf(dep.Path)
		}
		return s.DepIndexStats(), nil
	}
	return nil, errors.New("未知依赖：" + name)
}

// ProviderConfig returns the chat model config view (never returns the plaintext key).
func (s *Settings) ProviderConfig() ProviderConfig {
	prefs, _ := s.app.prefs.Provider()
	return ProviderConfig{
		Kind: prefs.Kind, Endpoint: prefs.Endpoint, Model: prefs.Model,
		ContextWindow: prefs.ContextWindow, MaxTokens: prefs.MaxTokens,
		APIKeySet: s.app.prefs.HasProviderKey(),
	}
}

func (s *Settings) SaveProviderConfig(ctx context.Context, patch ProviderConfigPatch) (ProviderConfig, error) {
	if err := s.app.prefs.SetProvider(patch); err != nil {
		return ProviderConfig{}, err
	}
	return s.ProviderConfig(), nil
}

// TestProvider tests the model endpoint with the given (or saved) config.
func (s *Settings) TestProvider(ctx context.Context, input ProviderTestInput) TestResult {
	prefs, savedKey := s.app.prefs.Provider()
	if strings.TrimSpace(input.Kind) != "" {
		prefs.Kind = strings.ToLower(strings.TrimSpace(input.Kind))
	}
	if strings.TrimSpace(input.Endpoint) != "" {
		prefs.Endpoint = input.Endpoint
	}
	if strings.TrimSpace(input.Model) != "" {
		prefs.Model = input.Model
	}
	key := savedKey
	if strings.TrimSpace(input.APIKey) != "" {
		key = strings.TrimSpace(input.APIKey)
	}
	return llm.RunProviderTest(prefs, key)
}

// RebuildIndex fully rebuilds the index (lexical + vector).
func (s *Settings) RebuildIndex(ctx context.Context) {
	s.app.index.Rebuild(func(progress IndexProgress) {
		s.app.emitIndexProgress(progress)
	})
}

// RebuildEmbeddings processes only missing vectors or those built with a different model.
func (s *Settings) RebuildEmbeddings(ctx context.Context) {
	s.app.rebuildVectors()
}

// ContextProviders returns built-in context providers and their enabled state.
func (s *Settings) ContextProviders() []ContextProviderInfo {
	disabled := map[string]bool{}
	for _, id := range s.app.prefs.DisabledProviders() {
		disabled[id] = true
	}
	out := make([]ContextProviderInfo, 0, len(providerRegistry))
	for _, provider := range providerRegistry {
		info := provider
		info.Enabled = !disabled[provider.ID]
		out = append(out, info)
	}
	return out
}

func (s *Settings) SetContextProvider(id string, enabled bool) ([]ContextProviderInfo, error) {
	known := false
	for _, provider := range providerRegistry {
		if provider.ID == id {
			known = true
			break
		}
	}
	if !known {
		return nil, errUnknownProvider(id)
	}
	s.app.prefs.SetProviderEnabled(id, enabled)
	return s.ContextProviders(), nil
}

// EmbeddingConfig returns the vector retrieval config view (never returns the plaintext key).
func (s *Settings) EmbeddingConfig() EmbeddingConfigView {
	prefs, _ := s.app.prefs.Embedding()
	stats := s.app.index.Stats()
	view := EmbeddingConfigView{
		Enabled: prefs.Enabled, Mode: prefs.Mode, Endpoint: prefs.Endpoint, Model: prefs.Model,
		BatchSize: prefs.BatchSize, APIKeySet: s.app.prefs.HasAPIKey(),
		IndexedChunks: stats.Vectors, TotalChunks: stats.Chunks, Building: stats.BuildingVectors,
		RuntimePath: prefs.RuntimePath, ModelPath: prefs.ModelPath, ManifestPath: prefs.ManifestPath,
	}
	if prefs.Mode == ModeManagedLocal {
		if manager := s.app.embeddingManager(); manager != nil {
			status := manager.Status()
			view.Model = status.Model
			view.RuntimeState = string(status.State)
			view.RuntimeMessage = status.Error
			view.RuntimeDownloaded = status.Downloaded
			view.RuntimeTotal = status.Total
		}
	}
	return view
}

// SaveEmbeddingConfig applies config changes and rebuilds vectors as needed.
func (s *Settings) SaveEmbeddingConfig(ctx context.Context, patch EmbeddingConfigPatch) (EmbeddingConfigView, error) {
	if err := s.app.prefs.SetEmbedding(patch); err != nil {
		return EmbeddingConfigView{}, err
	}
	prefs, apiKey := s.app.prefs.Embedding()
	s.app.configureEmbedLocal(prefs)
	embedder := activeEmbedder(s.app, prefs, apiKey)
	s.app.index.SetEmbedder(embedder)
	if embedder == nil {
		s.app.index.ClearVectors()
	} else {
		go s.app.rebuildVectors()
	}
	return s.EmbeddingConfig(), nil
}

// TestEmbedding tests endpoint connectivity with the given (or saved) config.
func (s *Settings) TestEmbedding(ctx context.Context, input EmbeddingTestInput) EmbeddingTestResult {
	prefs, savedKey := s.app.prefs.Embedding()
	mode := prefs.Mode
	if strings.TrimSpace(input.Mode) != "" {
		mode = strings.TrimSpace(input.Mode)
	}
	if mode == ModeManagedLocal {
		return s.testManagedEmbedding(ctx)
	}
	endpoint, model, key := prefs.Endpoint, prefs.Model, savedKey
	if strings.TrimSpace(input.Endpoint) != "" {
		endpoint = input.Endpoint
	}
	if strings.TrimSpace(input.Model) != "" {
		model = input.Model
	}
	if strings.TrimSpace(input.APIKey) != "" {
		key = input.APIKey
	}
	return embedding.TestEmbedding(endpoint, model, key)
}

func (s *Settings) testManagedEmbedding(ctx context.Context) EmbeddingTestResult {
	manager := s.app.embeddingManager()
	if manager == nil {
		return EmbeddingTestResult{OK: false, Message: "本地 embedding 运行时未初始化"}
	}
	ready, release, err := manager.Acquire(ctx)
	if err != nil {
		return EmbeddingTestResult{OK: false, Message: err.Error()}
	}
	defer release()
	client := embedding.NewLocalHTTPEmbedder(ready.BaseURL, ready.Model, 1, ready.ContextSize)
	if client == nil {
		return EmbeddingTestResult{OK: false, Message: "本地 embedding 端点无效"}
	}
	vectors, err := client.Embed([]string{"观照 embedding connectivity test"})
	if err != nil {
		return EmbeddingTestResult{OK: false, Message: err.Error()}
	}
	if len(vectors) == 0 || len(vectors[0]) == 0 {
		return EmbeddingTestResult{OK: false, Message: "端点未返回向量"}
	}
	return EmbeddingTestResult{
		OK:         true,
		Dimensions: ready.Dims,
		Message:    fmt.Sprintf("连接成功（%s，%d 维）", ready.Model, ready.Dims),
	}
}

func activeEmbedder(a *App, prefs EmbeddingPrefs, apiKey string) EmbeddingProvider {
	if !prefs.Enabled {
		return nil
	}
	if prefs.Mode == ModeManagedLocal {
		if a == nil {
			return nil
		}
		manager := a.embeddingManager()
		if manager == nil {
			return nil
		}
		return embedding.NewManagedEmbedder(manager, prefs.BatchSize)
	}
	embedder := embedding.NewHTTPEmbedder(prefs.Endpoint, prefs.Model, prefs.BatchSize, apiKey)
	if embedder == nil {
		return nil
	}
	return embedder
}
