package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

type EmbeddingPrefs struct {
	Enabled   bool   `json:"enabled"`
	Mode      string `json:"mode"`
	Endpoint  string `json:"endpoint"`
	Model     string `json:"model"`
	BatchSize int    `json:"batchSize"`
	// Managed-local overrides. Empty means "use <userData>/components/embedding/manifest.json";
	// when both RuntimePath and ModelPath are set the manifest/download is bypassed.
	RuntimePath  string `json:"runtimePath,omitempty"`
	ModelPath    string `json:"modelPath,omitempty"`
	ManifestPath string `json:"manifestPath,omitempty"`
}

// ProviderPrefs is the chat model configuration (the API key is stored separately in the keychain).
type ProviderPrefs struct {
	Kind          string `json:"kind"`
	Endpoint      string `json:"endpoint"`
	Model         string `json:"model"`
	ContextWindow int    `json:"contextWindow"`
}

type prefsFile struct {
	DisabledContextProviders []string       `json:"disabledContextProviders"`
	Embedding                EmbeddingPrefs `json:"embedding"`
	Provider                 ProviderPrefs  `json:"provider"`
	// Theme is "light" (default) or "dark".
	Theme string `json:"theme"`
	// Font is the UI font (primary Latin font + Chinese fallback font; empty = system default).
	Font FontConfig `json:"font"`
	// MaxToolRounds is the maximum number of consecutive read-only tool calls the model may make.
	MaxToolRounds int `json:"maxToolRounds"`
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
	// embeddingModeManagedLocal supervises a downloaded llama.cpp sidecar.
	embeddingModeRemote       = "remote"
	embeddingModeManagedLocal = "managed-local"
	themeLight                = "light"
	themeDark                 = "dark"
	// Allowed range for the unified content font size; 0 keeps each area's default size.
	minContentFontSize = 10
	maxContentFontSize = 28
	// Configurable range for tool call rounds.
	defaultToolRounds = 16
	minToolRounds     = 1
	maxToolRounds     = 50
)

func defaultProvider() ProviderPrefs {
	return ProviderPrefs{Kind: "anthropic", Endpoint: "", Model: "", ContextWindow: 128_000}
}

// NewPreferences loads preferences; when userData is empty, state lives in memory only.
func NewPreferences(userData string) *Preferences {
	return newPreferencesWithSecrets(userData, keychainSecrets{})
}

func newPreferencesWithSecrets(userData string, secret secretStore) *Preferences {
	p := &Preferences{secret: secret}
	p.data.Embedding = EmbeddingPrefs{Mode: embeddingModeRemote, Endpoint: defaultEndpoint, Model: defaultModel, BatchSize: 32}
	p.data.Provider = defaultProvider()
	p.data.MaxToolRounds = defaultToolRounds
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
	if parsed.Embedding.Mode != embeddingModeManagedLocal {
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
	parsed.Provider = provider
	if parsed.Theme != themeDark {
		parsed.Theme = themeLight
	}
	parsed.Font.Size = clampContentFontSize(parsed.Font.Size)
	if parsed.MaxToolRounds <= 0 {
		parsed.MaxToolRounds = defaultToolRounds
	} else if parsed.MaxToolRounds < minToolRounds {
		parsed.MaxToolRounds = minToolRounds
	} else if parsed.MaxToolRounds > maxToolRounds {
		parsed.MaxToolRounds = maxToolRounds
	}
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
func (p *Preferences) Embedding() (EmbeddingPrefs, string) {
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
func (p *Preferences) SetEmbedding(patch EmbeddingConfigPatch) error {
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
		if mode != embeddingModeRemote && mode != embeddingModeManagedLocal {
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
	if p.data.Theme == themeDark {
		return themeDark
	}
	return themeLight
}

func (p *Preferences) SetTheme(theme string) error {
	if theme != themeLight && theme != themeDark {
		return errors.New("主题只能是 light 或 dark")
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.data.Theme = theme
	p.saveLocked()
	return nil
}

// Fonts returns the UI font config; an empty string means use the system default font.
func (p *Preferences) Fonts() FontConfig {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Font
}

// SetFonts applies a font config patch; an empty string restores the system default for that field.
func (p *Preferences) SetFonts(patch FontConfigPatch) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	next := p.data.Font
	if patch.English != nil {
		next.English = clampFontName(*patch.English)
	}
	if patch.Chinese != nil {
		next.Chinese = clampFontName(*patch.Chinese)
	}
	if patch.Size != nil {
		next.Size = clampContentFontSize(*patch.Size)
	}
	p.data.Font = next
	p.saveLocked()
	return nil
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

func clampFontName(name string) string {
	name = strings.TrimSpace(name)
	if len(name) > 200 {
		name = name[:200]
	}
	return name
}

// Provider returns the chat model config and API key (plaintext stays in-process only).
func (p *Preferences) Provider() (ProviderPrefs, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.data.Provider, p.providerKey
}

func (p *Preferences) HasProviderKey() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.providerKey != ""
}

func (p *Preferences) SetProvider(patch ProviderConfigPatch) error {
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
