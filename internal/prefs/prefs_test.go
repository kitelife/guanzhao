package prefs

import (
	"errors"
	"dev.guanzhao.app/desktop/internal/model"
	"testing"
)

type memorySecrets struct {
	data map[string]string
	fail bool
}

func (m *memorySecrets) Get(key string) ([]byte, error) {
	if m.fail {
		return nil, errors.New("keychain unavailable")
	}
	if value, ok := m.data[key]; ok {
		return []byte(value), nil
	}
	return nil, errors.New("not found")
}

func (m *memorySecrets) Set(key string, value []byte) error {
	if m.fail {
		return errors.New("keychain unavailable")
	}
	if m.data == nil {
		m.data = map[string]string{}
	}
	m.data[key] = string(value)
	return nil
}

func (m *memorySecrets) Delete(key string) error {
	if m.fail {
		return errors.New("keychain unavailable")
	}
	delete(m.data, key)
	return nil
}

func TestThemePreference(t *testing.T) {
	dir := t.TempDir()
	prefs := newPreferencesWithSecrets(dir, &memorySecrets{})
	if got := prefs.Theme(); got != ThemeLight {
		t.Fatalf("default theme = %q, want light", got)
	}
	if err := prefs.SetTheme(ThemeDark); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).Theme(); got != ThemeDark {
		t.Fatalf("persisted theme = %q, want dark", got)
	}
	if err := prefs.SetTheme("blue"); err == nil {
		t.Fatal("invalid theme accepted")
	}
}

func TestFontPreference(t *testing.T) {
	dir := t.TempDir()
	prefs := newPreferencesWithSecrets(dir, &memorySecrets{})
	if got := prefs.Fonts(); got != (model.FontConfig{}) {
		t.Fatalf("default fonts = %+v, want empty (system)", got)
	}
	if err := prefs.SetFonts(model.FontConfigPatch{
		English: strPtr("Inter"), Chinese: strPtr(" PingFang SC "), Size: intPtr(16),
	}); err != nil {
		t.Fatal(err)
	}
	got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts()
	if got.English != "Inter" || got.Chinese != "PingFang SC" || got.Size != 16 {
		t.Fatalf("persisted fonts = %+v", got)
	}
	if err := prefs.SetFonts(model.FontConfigPatch{Size: intPtr(100)}); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts(); got.Size != maxContentFontSize {
		t.Fatalf("font size not clamped: %+v", got)
	}
	if err := prefs.SetFonts(model.FontConfigPatch{
		English: strPtr(""), Chinese: strPtr(""), Size: intPtr(0),
	}); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts(); got != (model.FontConfig{}) {
		t.Fatalf("fonts not reset: %+v", got)
	}
}

func TestToolRoundsPreference(t *testing.T) {
	dir := t.TempDir()
	prefs := newPreferencesWithSecrets(dir, &memorySecrets{})
	if got := prefs.MaxToolRounds(); got != defaultToolRounds {
		t.Fatalf("default tool rounds = %d, want %d", got, defaultToolRounds)
	}
	if err := prefs.SetMaxToolRounds(24); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).MaxToolRounds(); got != 24 {
		t.Fatalf("persisted tool rounds = %d, want 24", got)
	}
	if err := prefs.SetMaxToolRounds(maxToolRounds + 1); err == nil {
		t.Fatal("out-of-range tool rounds accepted")
	}
}

func TestProviderPreference(t *testing.T) {
	dir := t.TempDir()
	secrets := &memorySecrets{}
	prefs := newPreferencesWithSecrets(dir, secrets)
	if err := prefs.SetProvider(model.ProviderConfigPatch{
		Kind: strPtr("openai"), Endpoint: strPtr("http://127.0.0.1:11434/v1"),
		Model: strPtr("qwen2.5-coder"), ContextWindow: intPtr(32000), APIKey: strPtr("secret"),
	}); err != nil {
		t.Fatal(err)
	}
	reloaded := newPreferencesWithSecrets(dir, secrets)
	cfg, key := reloaded.Provider()
	if cfg.Kind != "openai" || cfg.Model != "qwen2.5-coder" || cfg.ContextWindow != 32000 {
		t.Fatalf("provider = %+v", cfg)
	}
	if key != "secret" {
		t.Fatalf("api key = %q", key)
	}
	if err := reloaded.SetProvider(model.ProviderConfigPatch{ClearAPIKey: true}); err != nil {
		t.Fatal(err)
	}
	if _, cleared := newPreferencesWithSecrets(dir, secrets).Provider(); cleared != "" {
		t.Fatalf("api key not cleared: %q", cleared)
	}
}

func TestProviderKeyFallbackWhenKeychainUnavailable(t *testing.T) {
	dir := t.TempDir()
	prefs := newPreferencesWithSecrets(dir, &memorySecrets{fail: true})
	if err := prefs.SetProvider(model.ProviderConfigPatch{Model: strPtr("m"), APIKey: strPtr("secret")}); err != nil {
		t.Fatal(err)
	}
	cfg, key := newPreferencesWithSecrets(dir, &memorySecrets{fail: true}).Provider()
	if key != "secret" {
		t.Fatalf("api key fallback = %q (provider %+v)", key, cfg)
	}
}

func strPtr(v string) *string { return &v }
func intPtr(v int) *int       { return &v }
