package prefs

import (
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/model"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

type prefsFile struct {
	DisabledContextProviders []string             `json:"disabledContextProviders"`
	Embedding                model.EmbeddingPrefs `json:"embedding"`
	Provider                 model.ProviderPrefs  `json:"provider"`
	// Theme is "light" (default) or "dark".
	Theme string `json:"theme"`
	// Font holds the per-region font configs (side panel / editor / chat & notes);
	// empty = system default.
	Font model.FontConfig `json:"font"`
	// MaxToolRounds is the maximum number of consecutive read-only tool calls the model may make.
	MaxToolRounds int `json:"maxToolRounds"`
	// Terminal holds the integrated terminal's configuration and panel height.
	Terminal model.TerminalPrefs `json:"terminal"`
	// Dependencies holds the app-level dependency sources (name → local path).
	Dependencies []model.DependencyConfig `json:"dependencies,omitempty"`
	// Keys are stored in the system keychain when possible; if the keychain is unavailable
	// (e.g., Linux without libsecret), they fall back to these fields.
	APIKeyFallback         string `json:"apiKey,omitempty"`
	ProviderAPIKeyFallback string `json:"providerApiKey,omitempty"`
}

// secretStore abstracts API key storage (backed by the system keychain in production).
type secretStore interface {
	Get(key string) ([]byte, error)
	Set(key string, value []byte) error
	Delete(key string) error
}

type keychainSecrets struct{}

func (keychainSecrets) Get(key string) ([]byte, error) {
	return mygo.Secrets.Service("dev.guanzhao.app").Get(key)
}
func (keychainSecrets) Set(key string, value []byte) error {
	return mygo.Secrets.Service("dev.guanzhao.app").Set(key, value)
}
func (keychainSecrets) Delete(key string) error {
	return mygo.Secrets.Service("dev.guanzhao.app").Delete(key)
}

// Preferences holds app preferences (userData/preferences.json plus API keys
// in the system keychain).
type Preferences struct {
	mu          sync.Mutex
	file        string
	data        prefsFile
	secret      secretStore
	apiKey      string
	providerKey string
}

const (
	embeddingKeyName = "embedding-api-key"
	providerKeyName  = "provider-api-key"
	defaultEndpoint  = "http://localhost:11434/v1"
	defaultModel     = "nomic-embed-text"
	// embeddingModeRemote uses the configured OpenAI-compatible endpoint;
	// ModeManagedLocal supervises a downloaded llama.cpp sidecar.
	embeddingModeRemote = "remote"
	ModeManagedLocal    = "managed-local"
	ThemeLight          = "light"
	ThemeDark           = "dark"
	// Allowed range for each region's font size; 0 keeps the region's default size.
	minContentFontSize = 10
	maxContentFontSize = 28
	// Configurable range for tool call rounds.
	defaultToolRounds = 16
	minToolRounds     = 1
	maxToolRounds     = 50

	// Terminal defaults and bounds.
	defaultTerminalFontSize   = 13
	minTerminalFontSize       = 9
	maxTerminalFontSize       = 32
	defaultTerminalScrollback = 10
	minTerminalScrollback     = 1
	maxTerminalScrollback     = 100
	defaultTerminalPanel      = 260
	minTerminalPanel          = 120
	maxTerminalPanel          = 1000
	TerminalCursorBlock       = "block"
	TerminalCursorBar         = "bar"
	TerminalCursorUnderline   = "underline"
)

func defaultProvider() model.ProviderPrefs {
	return model.ProviderPrefs{Kind: "anthropic", Endpoint: "", Model: "", ContextWindow: 128_000}
}

const maxProviderOutputTokens = 1_000_000

// New loads preferences; when userData is empty, state lives in memory only.
func New(userData string) *Preferences {
	return newPreferencesWithSecrets(userData, keychainSecrets{})
}

func newPreferencesWithSecrets(userData string, secret secretStore) *Preferences {
	p := &Preferences{secret: secret}
	p.data.Embedding = model.EmbeddingPrefs{Mode: embeddingModeRemote, Endpoint: defaultEndpoint, Model: defaultModel, BatchSize: 32}
	p.data.Provider = defaultProvider()
	p.data.MaxToolRounds = defaultToolRounds
	p.data.Terminal = normalizeTerminalPrefs(model.TerminalPrefs{})
	if userData != "" {
		p.file = filepath.Join(userData, "preferences.json")
	}
	p.load()
	return p
}

func (p *Preferences) load() {
	if p.file == "" {
		return
	}
	data, err := os.ReadFile(p.file)
	if err != nil {
		return
	}
	var parsed prefsFile
	if json.Unmarshal(data, &parsed) != nil {
		return
	}
	if parsed.Embedding.Endpoint == "" {
		parsed.Embedding.Endpoint = defaultEndpoint
	}
	if parsed.Embedding.Model == "" {
		parsed.Embedding.Model = defaultModel
	}
	if parsed.Embedding.BatchSize <= 0 {
		parsed.Embedding.BatchSize = 32
	}
	if parsed.Embedding.Mode != ModeManagedLocal {
		parsed.Embedding.Mode = embeddingModeRemote
	}
	provider := defaultProvider()
	if parsed.Provider.Kind == "anthropic" || parsed.Provider.Kind == "openai" {
		provider.Kind = parsed.Provider.Kind
	}
	provider.Endpoint = parsed.Provider.Endpoint
	provider.Model = parsed.Provider.Model
	if parsed.Provider.ContextWindow > 0 {
		provider.ContextWindow = parsed.Provider.ContextWindow
	}
	provider.MaxTokens = parsed.Provider.MaxTokens
	if provider.MaxTokens < 0 {
		provider.MaxTokens = 0
	} else if provider.MaxTokens > maxProviderOutputTokens {
		provider.MaxTokens = maxProviderOutputTokens
	}
	parsed.Provider = provider
	if parsed.Theme != ThemeDark {
		parsed.Theme = ThemeLight
	}
	parsed.Font = normalizeFontConfig(parsed.Font)
	if parsed.MaxToolRounds <= 0 {
		parsed.MaxToolRounds = defaultToolRounds
	} else if parsed.MaxToolRounds < minToolRounds {
		parsed.MaxToolRounds = minToolRounds
	} else if parsed.MaxToolRounds > maxToolRounds {
		parsed.MaxToolRounds = maxToolRounds
	}
	parsed.Terminal = normalizeTerminalPrefs(parsed.Terminal)
	parsed.Dependencies = normalizeDependencies(parsed.Dependencies)
	p.data = parsed
	// Key lookup: keychain first, then file fallback.
	if secret, err := p.secret.Get(embeddingKeyName); err == nil && len(secret) > 0 {
		p.apiKey = string(secret)
	} else if parsed.APIKeyFallback != "" {
		p.apiKey = parsed.APIKeyFallback
	}
	if secret, err := p.secret.Get(providerKeyName); err == nil && len(secret) > 0 {
		p.providerKey = string(secret)
	} else if parsed.ProviderAPIKeyFallback != "" {
		p.providerKey = parsed.ProviderAPIKeyFallback
	}
}

func (p *Preferences) saveLocked() {
	if p.file == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(p.file), 0o755)
	payload, err := json.MarshalIndent(p.data, "", "  ")
	if err != nil {
		return
	}
	tmp := p.file + ".tmp"
	if err := os.WriteFile(tmp, append(payload, '\n'), 0o644); err != nil {
		return
	}
	_ = os.Rename(tmp, p.file)
}

// DisabledProviders returns the ids of disabled ContextProviders.
func (p *Preferences) DisabledProviders() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]string(nil), p.data.DisabledContextProviders...)
}

// SetProviderEnabled records whether a ContextProvider is enabled.
func (p *Preferences) SetProviderEnabled(id string, enabled bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	set := map[string]bool{}
	for _, existing := range p.data.DisabledContextProviders {
		set[existing] = true
	}
	if enabled {
		delete(set, id)
	} else {
		set[id] = true
	}
	p.data.DisabledContextProviders = p.data.DisabledContextProviders[:0]
	for key := range set {
		p.data.DisabledContextProviders = append(p.data.DisabledContextProviders, key)
	}
	p.saveLocked()
}

// Embedding returns the current vector retrieval config (including the in-memory API key).
func (p *Preferences) Embedding() (model.EmbeddingPrefs, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Embedding, p.apiKey
}

func (p *Preferences) HasAPIKey() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.apiKey != ""
}

// SetEmbedding applies a config patch; a nil apiKey means unchanged, an empty string means clear.
func (p *Preferences) SetEmbedding(patch model.EmbeddingConfigPatch) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := p.data.Embedding
	if patch.Enabled != nil {
		next.Enabled = *patch.Enabled
	}
	if patch.Mode != nil {
		mode := strings.TrimSpace(*patch.Mode)
		if mode == "" {
			mode = embeddingModeRemote
		}
		if mode != embeddingModeRemote && mode != ModeManagedLocal {
			return errors.New("Embedding mode 只能是 remote 或 managed-local")
		}
		next.Mode = mode
	}
	if patch.Endpoint != nil {
		endpoint := strings.TrimSpace(*patch.Endpoint)
		if endpoint != "" && !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
			return errors.New("Embedding endpoint 需以 http:// 或 https:// 开头")
		}
		next.Endpoint = endpoint
	}
	if patch.Model != nil {
		next.Model = strings.TrimSpace(*patch.Model)
	}
	if patch.BatchSize != nil {
		next.BatchSize = clampBatch(*patch.BatchSize)
	}
	if patch.RuntimePath != nil {
		next.RuntimePath = strings.TrimSpace(*patch.RuntimePath)
	}
	if patch.ModelPath != nil {
		next.ModelPath = strings.TrimSpace(*patch.ModelPath)
	}
	if patch.ManifestPath != nil {
		next.ManifestPath = strings.TrimSpace(*patch.ManifestPath)
	}
	p.data.Embedding = next
	if patch.APIKey != nil || patch.ClearAPIKey {
		key := ""
		if patch.APIKey != nil {
			key = strings.TrimSpace(*patch.APIKey)
		}
		p.apiKey = key
		p.storeSecretLocked(embeddingKeyName, key, &p.data.APIKeyFallback)
	}
	p.saveLocked()
	if p.data.APIKeyFallback != "" {
		_ = os.Chmod(p.file, 0o600)
	}
	return nil
}

// Theme returns the UI theme ("light" or "dark", default light).
func (p *Preferences) Theme() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.data.Theme == ThemeDark {
		return ThemeDark
	}
	return ThemeLight
}

func (p *Preferences) SetTheme(theme string) error {
	if theme != ThemeLight && theme != ThemeDark {
		return errors.New("主题只能是 light 或 dark")
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.data.Theme = theme
	p.saveLocked()
	return nil
}

// Fonts returns the per-region font config; an empty string/0 means use the region default.
func (p *Preferences) Fonts() model.FontConfig {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Font
}

// SetFonts applies a per-region font patch; an empty string/0 restores the region default.
func (p *Preferences) SetFonts(patch model.FontConfigPatch) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := p.data.Font
	if patch.Sidebar != nil {
		next.Sidebar = applyFontGroupPatch(next.Sidebar, *patch.Sidebar)
	}
	if patch.Editor != nil {
		next.Editor = applyFontGroupPatch(next.Editor, *patch.Editor)
	}
	if patch.Chat != nil {
		next.Chat = applyFontGroupPatch(next.Chat, *patch.Chat)
	}
	p.data.Font = next
	p.saveLocked()
	return nil
}

func applyFontGroupPatch(group model.FontGroup, patch model.FontGroupPatch) model.FontGroup {
	if patch.English != nil {
		group.English = clampFontName(*patch.English)
	}
	if patch.Chinese != nil {
		group.Chinese = clampFontName(*patch.Chinese)
	}
	if patch.Size != nil {
		group.Size = clampContentFontSize(*patch.Size)
	}
	return group
}

func normalizeFontConfig(cfg model.FontConfig) model.FontConfig {
	cfg.Sidebar.Size = clampContentFontSize(cfg.Sidebar.Size)
	cfg.Editor.Size = clampContentFontSize(cfg.Editor.Size)
	cfg.Chat.Size = clampContentFontSize(cfg.Chat.Size)
	return cfg
}

// clampContentFontSize clamps the font size to a readable range; 0 keeps the default size.
func clampContentFontSize(size int) int {
	if size <= 0 {
		return 0
	}
	if size < minContentFontSize {
		return minContentFontSize
	}
	if size > maxContentFontSize {
		return maxContentFontSize
	}
	return size
}

func (p *Preferences) MaxToolRounds() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.data.MaxToolRounds <= 0 {
		return defaultToolRounds
	}
	return p.data.MaxToolRounds
}

func (p *Preferences) SetMaxToolRounds(rounds int) error {
	if rounds < minToolRounds || rounds > maxToolRounds {
		return fmt.Errorf("工具调用轮次需在 %d–%d 之间", minToolRounds, maxToolRounds)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.data.MaxToolRounds = rounds
	p.saveLocked()
	return nil
}

// Terminal returns the terminal configuration.
func (p *Preferences) Terminal() model.TerminalConfig {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Terminal.TerminalConfig
}

// TerminalPanelHeight returns the height of the terminal panel in DIPs.
func (p *Preferences) TerminalPanelHeight() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return normalizeTerminalPanel(p.data.Terminal.PanelHeight)
}

// SetTerminalPanelHeight remembers the height of the terminal panel.
func (p *Preferences) SetTerminalPanelHeight(height int) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.data.Terminal.PanelHeight = normalizeTerminalPanel(height)
	p.saveLocked()
	return nil
}

// SetTerminal applies a terminal configuration patch.
func (p *Preferences) SetTerminal(patch model.TerminalConfigPatch) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := p.data.Terminal
	if patch.Shell != nil {
		next.Shell = clampTerminalText(*patch.Shell, 500)
	}
	if patch.FontFamily != nil {
		next.FontFamily = clampTerminalText(*patch.FontFamily, 200)
	}
	if patch.FontSize != nil {
		if *patch.FontSize == 0 {
			next.FontSize = defaultTerminalFontSize
		} else {
			next.FontSize = clampInt(*patch.FontSize, minTerminalFontSize, maxTerminalFontSize)
		}
	}
	if patch.Cursor != nil {
		cursor := strings.ToLower(strings.TrimSpace(*patch.Cursor))
		switch cursor {
		case "", TerminalCursorBlock, TerminalCursorBar, TerminalCursorUnderline:
			next.Cursor = cursor
		default:
			return errors.New("终端光标只能是 block、bar 或 underline")
		}
	}
	if patch.ScrollbackMB != nil {
		if *patch.ScrollbackMB == 0 {
			next.ScrollbackMB = defaultTerminalScrollback
		} else {
			next.ScrollbackMB = clampInt(*patch.ScrollbackMB, minTerminalScrollback, maxTerminalScrollback)
		}
	}
	if patch.CopyOnSelect != nil {
		next.CopyOnSelect = *patch.CopyOnSelect
	}
	if patch.ShellIntegration != nil {
		next.ShellIntegration = *patch.ShellIntegration
	}
	p.data.Terminal = normalizeTerminalPrefs(next)
	p.saveLocked()
	return nil
}

func normalizeTerminalPrefs(prefs model.TerminalPrefs) model.TerminalPrefs {
	if prefs.FontSize == 0 {
		prefs.FontSize = defaultTerminalFontSize
	} else {
		prefs.FontSize = clampInt(prefs.FontSize, minTerminalFontSize, maxTerminalFontSize)
	}
	if prefs.ScrollbackMB == 0 {
		prefs.ScrollbackMB = defaultTerminalScrollback
	} else {
		prefs.ScrollbackMB = clampInt(prefs.ScrollbackMB, minTerminalScrollback, maxTerminalScrollback)
	}
	switch strings.ToLower(strings.TrimSpace(prefs.Cursor)) {
	case TerminalCursorBar:
		prefs.Cursor = TerminalCursorBar
	case TerminalCursorUnderline:
		prefs.Cursor = TerminalCursorUnderline
	default:
		prefs.Cursor = TerminalCursorBlock
	}
	prefs.Shell = clampTerminalText(prefs.Shell, 500)
	prefs.FontFamily = clampTerminalText(prefs.FontFamily, 200)
	prefs.PanelHeight = normalizeTerminalPanel(prefs.PanelHeight)
	return prefs
}

func normalizeTerminalPanel(height int) int {
	if height == 0 {
		return defaultTerminalPanel
	}
	return clampInt(height, minTerminalPanel, maxTerminalPanel)
}

func clampInt(value, lo, hi int) int {
	if value < lo {
		return lo
	}
	if value > hi {
		return hi
	}
	return value
}

func clampTerminalText(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len(text) > limit {
		text = text[:limit]
	}
	return text
}

func clampFontName(name string) string {
	name = strings.TrimSpace(name)
	if len(name) > 200 {
		name = name[:200]
	}
	return name
}

// Provider returns the chat model config and API key (plaintext stays in-process only).
func (p *Preferences) Provider() (model.ProviderPrefs, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Provider, p.providerKey
}

func (p *Preferences) HasProviderKey() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.providerKey != ""
}

func (p *Preferences) SetProvider(patch model.ProviderConfigPatch) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := p.data.Provider
	if patch.Kind != nil {
		kind := strings.ToLower(strings.TrimSpace(*patch.Kind))
		if kind != "anthropic" && kind != "openai" {
			return errors.New("不支持的模型类型（anthropic / openai）")
		}
		next.Kind = kind
	}
	if patch.Endpoint != nil {
		endpoint := strings.TrimSpace(*patch.Endpoint)
		if endpoint != "" && !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
			return errors.New("Endpoint 需以 http:// 或 https:// 开头")
		}
		next.Endpoint = endpoint
	}
	if patch.Model != nil {
		next.Model = strings.TrimSpace(*patch.Model)
	}
	if patch.ContextWindow != nil {
		window := *patch.ContextWindow
		if window < 8_000 {
			window = 8_000
		}
		if window > 2_000_000 {
			window = 2_000_000
		}
		next.ContextWindow = window
	}
	if patch.MaxTokens != nil {
		tokens := *patch.MaxTokens
		if tokens < 0 {
			tokens = 0
		}
		if tokens > maxProviderOutputTokens {
			tokens = maxProviderOutputTokens
		}
		next.MaxTokens = tokens
	}
	p.data.Provider = next
	if patch.APIKey != nil || patch.ClearAPIKey {
		key := ""
		if patch.APIKey != nil {
			key = strings.TrimSpace(*patch.APIKey)
		}
		p.providerKey = key
		p.storeSecretLocked(providerKeyName, key, &p.data.ProviderAPIKeyFallback)
	}
	p.saveLocked()
	if p.data.ProviderAPIKeyFallback != "" {
		_ = os.Chmod(p.file, 0o600)
	}
	return nil
}

func (p *Preferences) storeSecretLocked(name, value string, fallback *string) {
	*fallback = ""
	if value == "" {
		_ = p.secret.Delete(name)
		return
	}
	if err := p.secret.Set(name, []byte(value)); err != nil {
		// Keychain unavailable: fall back to a 0600 file field.
		*fallback = value
	}
}

func clampBatch(n int) int {
	if n < 1 {
		return 32
	}
	if n > 128 {
		return 128
	}
	return n
}

// normalizeDependencies trims entries and drops invalid ones (bad names kept as-is;
// path existence is validated at use time so a temporarily missing checkout does
// not wipe the config).
func normalizeDependencies(list []model.DependencyConfig) []model.DependencyConfig {
	out := make([]model.DependencyConfig, 0, len(list))
	for _, dep := range list {
		dep.Name = strings.TrimSpace(dep.Name)
		dep.Path = strings.TrimSpace(dep.Path)
		if dep.Name == "" || dep.Path == "" {
			continue
		}
		out = append(out, dep)
	}
	return out
}

// Dependencies returns the app-level dependency sources.
func (p *Preferences) Dependencies() []model.DependencyConfig {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]model.DependencyConfig(nil), p.data.Dependencies...)
}

// SetDependencies replaces the app-level dependency sources (each entry must
// have a valid name and an existing directory that is neither / nor $HOME).
func (p *Preferences) SetDependencies(list []model.DependencyConfig) error {
	if len(list) > deps.MaxDeps {
		return fmt.Errorf("依赖数量不能超过 %d 个", deps.MaxDeps)
	}
	next := make([]model.DependencyConfig, 0, len(list))
	names := map[string]bool{}
	for _, dep := range list {
		dep.Name = strings.TrimSpace(dep.Name)
		dep.Path = deps.ExpandPath(dep.Path, "")
		if err := deps.Validate(dep); err != nil {
			return fmt.Errorf("依赖「%s」: %v", dep.Name, err)
		}
		if names[dep.Name] {
			return fmt.Errorf("依赖名「%s」重复", dep.Name)
		}
		names[dep.Name] = true
		next = append(next, dep)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.data.Dependencies = next
	p.saveLocked()
	return nil
}
