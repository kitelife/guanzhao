package prefs

import (
	"dev.guanzhao.app/internal/model"
	"errors"
	"os"
	"path/filepath"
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
		Sidebar: &model.FontGroupPatch{English: strPtr("Inter"), Chinese: strPtr(" PingFang SC "), Size: intPtr(16)},
		Editor:  &model.FontGroupPatch{English: strPtr("JetBrains Mono"), Size: intPtr(14)},
		Chat:    &model.FontGroupPatch{Chinese: strPtr("Songti SC"), Size: intPtr(15)},
	}); err != nil {
		t.Fatal(err)
	}
	got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts()
	if got.Sidebar.English != "Inter" || got.Sidebar.Chinese != "PingFang SC" || got.Sidebar.Size != 16 {
		t.Fatalf("persisted sidebar fonts = %+v", got.Sidebar)
	}
	if got.Editor.English != "JetBrains Mono" || got.Editor.Size != 14 {
		t.Fatalf("persisted editor fonts = %+v", got.Editor)
	}
	if got.Chat.Chinese != "Songti SC" || got.Chat.Size != 15 {
		t.Fatalf("persisted chat fonts = %+v", got.Chat)
	}
	if err := prefs.SetFonts(model.FontConfigPatch{
		Editor: &model.FontGroupPatch{Size: intPtr(100)},
	}); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts(); got.Editor.Size != maxContentFontSize {
		t.Fatalf("font size not clamped: %+v", got.Editor)
	}
	if err := prefs.SetFonts(model.FontConfigPatch{
		Sidebar: &model.FontGroupPatch{English: strPtr(""), Chinese: strPtr(""), Size: intPtr(0)},
		Editor:  &model.FontGroupPatch{English: strPtr(""), Chinese: strPtr(""), Size: intPtr(0)},
		Chat:    &model.FontGroupPatch{English: strPtr(""), Chinese: strPtr(""), Size: intPtr(0)},
	}); err != nil {
		t.Fatal(err)
	}
	if got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts(); got != (model.FontConfig{}) {
		t.Fatalf("fonts not reset: %+v", got)
	}
}

func TestLegacyFontConfigMigratesToAllRegions(t *testing.T) {
	dir := t.TempDir()
	legacy := []byte(`{"font":{"english":"Inter","chinese":"PingFang SC","size":16}}`)
	if err := os.WriteFile(filepath.Join(dir, "preferences.json"), legacy, 0o644); err != nil {
		t.Fatal(err)
	}
	got := newPreferencesWithSecrets(dir, &memorySecrets{}).Fonts()
	want := model.FontGroup{English: "Inter", Chinese: "PingFang SC", Size: 16}
	if got.Sidebar != want || got.Editor != want || got.Chat != want {
		t.Fatalf("legacy fonts not migrated: %+v", got)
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
		Model: strPtr("qwen2.5-coder"), ContextWindow: intPtr(32000),
		MaxTokens: intPtr(16000), APIKey: strPtr("secret"),
	}); err != nil {
		t.Fatal(err)
	}
	reloaded := newPreferencesWithSecrets(dir, secrets)
	cfg, key := reloaded.Provider()
	if cfg.Kind != "openai" || cfg.Model != "qwen2.5-coder" || cfg.ContextWindow != 32000 || cfg.MaxTokens != 16000 {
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

func TestTerminalPreference(t *testing.T) {
	dir := t.TempDir()
	prefs := newPreferencesWithSecrets(dir, &memorySecrets{})
	got := prefs.Terminal()
	if got.FontSize != defaultTerminalFontSize || got.ScrollbackMB != defaultTerminalScrollback || got.Cursor != TerminalCursorBlock {
		t.Fatalf("terminal defaults = %+v", got)
	}
	if err := prefs.SetTerminal(model.TerminalConfigPatch{
		Shell:        strPtr(" /bin/zsh "),
		FontFamily:   strPtr("JetBrains Mono, monospace"),
		FontSize:     intPtr(18),
		Cursor:       strPtr("bar"),
		ScrollbackMB: intPtr(25),
		CopyOnSelect: boolPtr(true),
	}); err != nil {
		t.Fatal(err)
	}
	if err := prefs.SetTerminalPanelHeight(420); err != nil {
		t.Fatal(err)
	}
	reloaded := newPreferencesWithSecrets(dir, &memorySecrets{})
	got = reloaded.Terminal()
	if got.Shell != "/bin/zsh" || got.FontSize != 18 || got.Cursor != TerminalCursorBar ||
		got.ScrollbackMB != 25 || !got.CopyOnSelect {
		t.Fatalf("persisted terminal config = %+v", got)
	}
	if height := reloaded.TerminalPanelHeight(); height != 420 {
		t.Fatalf("persisted panel height = %d", height)
	}
	if err := reloaded.SetTerminal(model.TerminalConfigPatch{FontSize: intPtr(1000), ScrollbackMB: intPtr(-1), Cursor: strPtr("beam")}); err == nil {
		t.Fatal("invalid cursor accepted")
	}
	clamped := reloaded.Terminal()
	if clamped.FontSize != 18 || clamped.ScrollbackMB != 25 {
		t.Fatalf("invalid patch changed config = %+v", clamped)
	}
}

func boolPtr(v bool) *bool { return &v }
