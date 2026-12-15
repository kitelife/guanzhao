package model

import "encoding/json"

// Domain types: JSON fields map one-to-one to the TS contract in packages/protocol
// (the generated client exports these structs as TS interfaces of the same name).

type Position struct {
	Line   int `json:"line"`
	Column int `json:"column"`
}

type Range struct {
	Start Position `json:"start"`
	End   Position `json:"end"`
}

type FileNode struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size,omitempty"`
	Language string `json:"language,omitempty"`
}

type TextDocument struct {
	Path      string `json:"path"`
	Text      string `json:"text"`
	Language  string `json:"language"`
	Truncated bool   `json:"truncated"`
}

// FileChange is one watched-file event; paths are project-relative and slash-separated.
type FileChange struct {
	Op      string `json:"op"`
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	IsDir   bool   `json:"isDir"`
}

// WorkspaceChanges is a coalesced batch of file events for one project root.
type WorkspaceChanges struct {
	RootPath string       `json:"rootPath"`
	Changes  []FileChange `json:"changes"`
}

// TextSearchMatch is one line hit from a project/directory keyword search. Lines and
// columns are zero-based so the renderer can feed them to openFileAt/reveal directly.
type TextSearchMatch struct {
	Path   string `json:"path"`
	Line   int    `json:"line"`
	Column int    `json:"column"`
	Text   string `json:"text"`
}

type TextSearchResult struct {
	Matches   []TextSearchMatch `json:"matches"`
	Truncated bool              `json:"truncated"`
	Files     int               `json:"files"`
}

// ReadingProjectState is one project's saved reading session: open editor tabs in tab
// order, the active tab, and each tab's scroll offset.
type ReadingProjectState struct {
	OpenFiles  []string       `json:"openFiles"`
	ActiveFile string         `json:"activeFile"`
	ScrollTop  map[string]int `json:"scrollTop"`
	UpdatedAt  int64          `json:"updatedAt,omitempty"`
}

type SymbolNode struct {
	ID        string       `json:"id"`
	Kind      string       `json:"kind"`
	Name      string       `json:"name"`
	Signature string       `json:"signature"`
	Range     Range        `json:"range"`
	FullRange Range        `json:"fullRange"`
	Children  []SymbolNode `json:"children"`
	Language  string       `json:"language"`
}

type IndexProgress struct {
	Done    int    `json:"done"`
	Total   int    `json:"total"`
	Current string `json:"current"`
	Skipped int    `json:"skipped"`
	Phase   string `json:"phase,omitempty"`
	Error   string `json:"error,omitempty"`
	// Source distinguishes the indexing target: empty (or "project") for the
	// project index, "dep:<name>" for a dependency source.
	Source string `json:"source,omitempty"`
}

type IndexStats struct {
	Files           int  `json:"files"`
	Symbols         int  `json:"symbols"`
	Chunks          int  `json:"chunks"`
	Vectors         int  `json:"vectors"`
	Building        bool `json:"building"`
	BuildingVectors bool `json:"buildingVectors"`
}

type NoteAnchor struct {
	Path      string `json:"path"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
}

type CodeNote struct {
	ID        string      `json:"id"`
	Anchor    *NoteAnchor `json:"anchor,omitempty"`
	Title     string      `json:"title"`
	Body      string      `json:"body"`
	Question  string      `json:"question,omitempty"`
	Answer    string      `json:"answer,omitempty"`
	Tags      []string    `json:"tags"`
	CreatedAt int64       `json:"createdAt"`
	UpdatedAt int64       `json:"updatedAt"`
}

type NoteCreateInput struct {
	Anchor   *NoteAnchor `json:"anchor,omitempty"`
	Title    string      `json:"title"`
	Body     string      `json:"body"`
	Tags     []string    `json:"tags"`
	Question string      `json:"question,omitempty"`
	Answer   string      `json:"answer,omitempty"`
}

// NoteUpdateInput uses pointers to distinguish "not provided" from "clear"; Anchor is raw JSON
// so that "not provided", "null (remove anchor)", and an object can be told apart.
type NoteUpdateInput struct {
	Anchor json.RawMessage `json:"anchor,omitempty"`
	Title  *string         `json:"title,omitempty"`
	Body   *string         `json:"body,omitempty"`
	Tags   []string        `json:"tags,omitempty"`
	// Question/Answer use raw JSON: distinguishes "not provided", "null (clear)", and a string.
	Question json.RawMessage `json:"question,omitempty"`
	Answer   json.RawMessage `json:"answer,omitempty"`
}

type AskScope struct {
	Type      string `json:"type"`
	Path      string `json:"path,omitempty"`
	SymbolID  string `json:"symbolId,omitempty"`
	Range     *Range `json:"range,omitempty"`
	Signature string `json:"signature,omitempty"`
	Name      string `json:"name,omitempty"`
	Workspace string `json:"workspaceId,omitempty"`
}

type AskRequest struct {
	SessionID string   `json:"sessionId,omitempty"`
	Scope     AskScope `json:"scope"`
	Question  string   `json:"question"`
}

type AskResult struct {
	SessionID   string `json:"sessionId"`
	Disposition string `json:"disposition"`
}

type ChatStreamEvent struct {
	Kind      string `json:"kind"`
	SessionID string `json:"sessionId"`
	Delta     string `json:"delta,omitempty"`
	ToolName  string `json:"toolName,omitempty"`
	OK        bool   `json:"ok,omitempty"`
	Aborted   bool   `json:"aborted,omitempty"`
	Message   string `json:"message,omitempty"`
}

type SessionMeta struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	CreatedAt int64  `json:"createdAt"`
}

type StoredMessage struct {
	ID        string  `json:"id"`
	Role      string  `json:"role"`
	Content   string  `json:"content"`
	ScopeJSON *string `json:"scopeJson"`
	CreatedAt int64   `json:"createdAt"`
}

type ReplayToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments,omitempty"`
}

type ReplayMessage struct {
	ID        string           `json:"id"`
	Role      string           `json:"role"`
	Content   string           `json:"content"`
	Thinking  string           `json:"thinking,omitempty"`
	ToolCalls []ReplayToolCall `json:"toolCalls,omitempty"`
	ToolName  string           `json:"toolName,omitempty"`
	IsError   bool             `json:"isError,omitempty"`
	Model     string           `json:"model,omitempty"`
	// ScopeJSON is the ask scope captured for user questions; history views use it to
	// restore the selected code anchor after reopening a session.
	ScopeJSON *string `json:"scopeJson,omitempty"`
	Timestamp int64   `json:"timestamp"`
}

type ReplayUsage struct {
	Input  float64 `json:"input"`
	Output float64 `json:"output"`
	Total  float64 `json:"total"`
	Cost   float64 `json:"cost"`
}

type SessionReplay struct {
	SessionID   string          `json:"sessionId"`
	Title       string          `json:"title"`
	PiSessionID string          `json:"piSessionId,omitempty"`
	CreatedAt   int64           `json:"createdAt,omitempty"`
	Messages    []ReplayMessage `json:"messages"`
	Usage       *ReplayUsage    `json:"usage,omitempty"`
	FromIndex   bool            `json:"fromIndex,omitempty"`
}

type HoverInfo struct {
	Contents string `json:"contents"`
	Range    *Range `json:"range,omitempty"`
}

type LocationRef struct {
	Path  string `json:"path"`
	Range Range  `json:"range"`
}

type DiagnosticInfo struct {
	Path     string `json:"path"`
	Range    Range  `json:"range"`
	Severity int    `json:"severity"`
	Message  string `json:"message"`
	Source   string `json:"source,omitempty"`
	Code     string `json:"code,omitempty"`
}

type LspServerStatus struct {
	LanguageID      string `json:"languageId"`
	DisplayName     string `json:"displayName"`
	Command         string `json:"command"`
	Found           bool   `json:"found"`
	Active          bool   `json:"active"`
	InstallCmd      string `json:"installCmd"`
	AutoInstallable bool   `json:"autoInstallable"`
}

type InstallResult struct {
	OK     bool   `json:"ok"`
	Output string `json:"output"`
}

// FontGroup is one region's font config (primary Latin font + Chinese fallback font + size;
// empty/0 = system default).
type FontGroup struct {
	English string `json:"english"`
	Chinese string `json:"chinese"`
	// Size is the region's font size in px; 0 = the region's default.
	Size int `json:"size"`
}

// FontConfig holds the three independently configurable reading regions:
// the side panel (files/outline/problems/references), the editor, and the
// chat/notes column.
type FontConfig struct {
	Sidebar FontGroup `json:"sidebar"`
	Editor  FontGroup `json:"editor"`
	Chat    FontGroup `json:"chat"`
}

// UnmarshalJSON migrates the legacy flat font config (english/chinese/size) by applying it
// to all three regions; the grouped shape is read as-is.
func (c *FontConfig) UnmarshalJSON(data []byte) error {
	type group struct {
		English string `json:"english"`
		Chinese string `json:"chinese"`
		Size    int    `json:"size"`
	}
	var raw struct {
		Sidebar *group `json:"sidebar"`
		Editor  *group `json:"editor"`
		Chat    *group `json:"chat"`
		// Legacy pre-region fields.
		English string `json:"english"`
		Chinese string `json:"chinese"`
		Size    int    `json:"size"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	toGroup := func(g *group) FontGroup {
		if g == nil {
			return FontGroup{}
		}
		return FontGroup{English: g.English, Chinese: g.Chinese, Size: g.Size}
	}
	c.Sidebar = toGroup(raw.Sidebar)
	c.Editor = toGroup(raw.Editor)
	c.Chat = toGroup(raw.Chat)
	if raw.Sidebar == nil && raw.Editor == nil && raw.Chat == nil &&
		(raw.English != "" || raw.Chinese != "" || raw.Size != 0) {
		legacy := FontGroup{English: raw.English, Chinese: raw.Chinese, Size: raw.Size}
		c.Sidebar, c.Editor, c.Chat = legacy, legacy, legacy
	}
	return nil
}

// FontGroupPatch updates only the provided fields of one region.
type FontGroupPatch struct {
	English *string `json:"english,omitempty"`
	Chinese *string `json:"chinese,omitempty"`
	Size    *int    `json:"size,omitempty"`
}

// FontConfigPatch updates only the provided regions/fields; empty string/0 restores defaults.
type FontConfigPatch struct {
	Sidebar *FontGroupPatch `json:"sidebar,omitempty"`
	Editor  *FontGroupPatch `json:"editor,omitempty"`
	Chat    *FontGroupPatch `json:"chat,omitempty"`
}

// ProviderConfig is the chat model config (the API key is never returned).
type ProviderConfig struct {
	// Kind is "anthropic" or "openai" (OpenAI-compatible endpoints).
	Kind          string `json:"kind"`
	Endpoint      string `json:"endpoint"`
	Model         string `json:"model"`
	ContextWindow int    `json:"contextWindow"`
	// MaxTokens is the output token limit; 0 uses the provider-specific default.
	MaxTokens int  `json:"maxTokens"`
	APIKeySet bool `json:"apiKeySet"`
}

// ProviderConfigPatch updates only the provided fields; an empty APIKey string means clear.
type ProviderConfigPatch struct {
	Kind          *string `json:"kind,omitempty"`
	Endpoint      *string `json:"endpoint,omitempty"`
	Model         *string `json:"model,omitempty"`
	ContextWindow *int    `json:"contextWindow,omitempty"`
	MaxTokens     *int    `json:"maxTokens,omitempty"`
	APIKey        *string `json:"apiKey,omitempty"`
	ClearAPIKey   bool    `json:"clearApiKey,omitempty"`
}

// ProviderTestInput is the input for "test connection" (blank fields use the saved config).
type ProviderTestInput struct {
	Kind     string `json:"kind"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	APIKey   string `json:"apiKey,omitempty"`
}

// TestResult is a connectivity test result.
type TestResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

type ContextProviderInfo struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
	Description string `json:"description"`
	Enabled     bool   `json:"enabled"`
}

type EmbeddingConfigView struct {
	Enabled       bool   `json:"enabled"`
	Mode          string `json:"mode"`
	Endpoint      string `json:"endpoint"`
	Model         string `json:"model"`
	BatchSize     int    `json:"batchSize"`
	APIKeySet     bool   `json:"apiKeySet"`
	IndexedChunks int    `json:"indexedChunks"`
	TotalChunks   int    `json:"totalChunks"`
	Building      bool   `json:"building"`
	// RuntimeState/RuntimeMessage report the managed-local sidecar lifecycle.
	RuntimeState      string `json:"runtimeState,omitempty"`
	RuntimeMessage    string `json:"runtimeMessage,omitempty"`
	RuntimeDownloaded int64  `json:"runtimeDownloaded,omitempty"`
	RuntimeTotal      int64  `json:"runtimeTotal,omitempty"`
	// Managed-local path overrides (empty = use manifest.json / download).
	RuntimePath  string `json:"runtimePath,omitempty"`
	ModelPath    string `json:"modelPath,omitempty"`
	ManifestPath string `json:"manifestPath,omitempty"`
}

type EmbeddingConfigPatch struct {
	Enabled      *bool   `json:"enabled,omitempty"`
	Mode         *string `json:"mode,omitempty"`
	Endpoint     *string `json:"endpoint,omitempty"`
	Model        *string `json:"model,omitempty"`
	BatchSize    *int    `json:"batchSize,omitempty"`
	RuntimePath  *string `json:"runtimePath,omitempty"`
	ModelPath    *string `json:"modelPath,omitempty"`
	ManifestPath *string `json:"manifestPath,omitempty"`
	// Empty string = clear; omitted = unchanged.
	APIKey *string `json:"apiKey,omitempty"`
	// ClearAPIKey is set by the renderer for "clear API key"
	// (JSON null cannot be expressed with a pointer).
	ClearAPIKey bool `json:"clearApiKey,omitempty"`
}

type EmbeddingTestInput struct {
	Mode     string `json:"mode,omitempty"`
	Endpoint string `json:"endpoint"`
	Model    string `json:"model"`
	APIKey   string `json:"apiKey,omitempty"`
}

type EmbeddingTestResult struct {
	OK         bool   `json:"ok"`
	Dimensions int    `json:"dimensions,omitempty"`
	Message    string `json:"message"`
}

// OpenResult is the result of opening a workspace.
type OpenResult struct {
	RootPath string `json:"rootPath"`
	Name     string `json:"name"`
}

// GitCommit is one entry in a git repository's recent commit history.
type GitCommit struct {
	Hash  string `json:"hash"`
	Title string `json:"title"`
}

// GitRepoInfo describes the opened project's git repository
// (nil when the project is not a git work tree).
type GitRepoInfo struct {
	// Branch is the checked-out branch name (empty when HEAD is detached).
	Branch string `json:"branch,omitempty"`
	// Detached is true when HEAD is not on a branch.
	Detached bool `json:"detached,omitempty"`
	// CommitHash is the HEAD commit's short hash.
	CommitHash string `json:"commitHash,omitempty"`
	// CommitTitle is the HEAD commit's subject (needs the git binary).
	CommitTitle string `json:"commitTitle,omitempty"`
	// RemoteURL is the remote origin's URL (empty when unset).
	RemoteURL string `json:"remoteUrl,omitempty"`
	// Dirty reports uncommitted changes (needs the git binary; nil = unknown).
	Dirty *bool `json:"dirty,omitempty"`
	// DirtyFiles is the number of uncommitted entries (needs the git binary).
	DirtyFiles int `json:"dirtyFiles,omitempty"`
	// RecentCommits lists the most recent commits (needs the git binary).
	RecentCommits []GitCommit `json:"recentCommits,omitempty"`
}

// EmbeddingPrefs is the persisted vector-retrieval configuration.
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
	// MaxTokens is the output token limit; 0 uses the provider-specific default.
	MaxTokens int `json:"maxTokens"`
}

// TerminalConfig is the terminal's user configuration. Empty values keep the
// terminal plugin's defaults (the login shell, the system monospaced font).
type TerminalConfig struct {
	// Shell runs instead of the user's login shell, e.g. "/bin/zsh".
	Shell string `json:"shell"`
	// FontFamily is a family list as CSS takes it; empty uses the system's
	// monospaced font.
	FontFamily string `json:"fontFamily"`
	// FontSize is in DIPs; 0 uses the plugin's default (13).
	FontSize int `json:"fontSize"`
	// Cursor is "block", "bar" or "underline"; empty uses "block".
	Cursor string `json:"cursor"`
	// ScrollbackMB is how much output to keep above the screen; 0 uses 10.
	ScrollbackMB int `json:"scrollbackMb"`
	// CopyOnSelect copies a selection to the clipboard as it ends.
	CopyOnSelect bool `json:"copyOnSelect"`
	// ShellIntegration marks zsh prompts so resizing clears the old layout.
	ShellIntegration bool `json:"shellIntegration"`
}

// TerminalConfigPatch updates only the provided fields.
type TerminalConfigPatch struct {
	Shell            *string `json:"shell,omitempty"`
	FontFamily       *string `json:"fontFamily,omitempty"`
	FontSize         *int    `json:"fontSize,omitempty"`
	Cursor           *string `json:"cursor,omitempty"`
	ScrollbackMB     *int    `json:"scrollbackMb,omitempty"`
	CopyOnSelect     *bool   `json:"copyOnSelect,omitempty"`
	ShellIntegration *bool   `json:"shellIntegration,omitempty"`
}

// TerminalStatus is the terminal panel's state, sent to the renderer and on
// every change (opening, closing, the shell exiting, project switching).
type TerminalStatus struct {
	Open     bool   `json:"open"`
	RootPath string `json:"rootPath"`
	Running  bool   `json:"running"`
	// PanelHeight is the terminal pane's height in CSS pixels.
	PanelHeight int `json:"panelHeight"`
}

// TerminalFrame is what the renderer's terminal shows next: a base64 VT
// stream since the last frame, or a full screen after reset.
type TerminalFrame struct {
	Data    string `json:"data"`
	Reset   bool   `json:"reset"`
	Running bool   `json:"running"`
	Title   string `json:"title"`
}

// TerminalPrefs is the persisted terminal configuration plus the panel height
// (kept apart from TerminalConfig so the renderer never edits the layout).
type TerminalPrefs struct {
	TerminalConfig
	PanelHeight int `json:"panelHeight"`
}

// DependencyConfig maps a dependency name to a local source checkout that the
// read-only tools may access through the "dep:<name>/..." path namespace.
type DependencyConfig struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// DependencyView is one configured dependency source with runtime status
// (shown by the settings page and the trust dialog).
type DependencyView struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Scope is "global" (app preferences) or "project" (.guanzhao/deps.json).
	Scope string `json:"scope"`
	// Available reports whether the path is an existing directory.
	Available bool `json:"available"`
}

// ProjectDepsView is the current project's dependency configuration state.
type ProjectDepsView struct {
	RootPath string           `json:"rootPath"`
	Deps     []DependencyView `json:"deps"`
	// NeedsTrust is true when an unconfirmed .guanzhao/deps.json exists.
	NeedsTrust bool `json:"needsTrust"`
	// Trusted is true when the project's deps.json has been confirmed.
	Trusted bool `json:"trusted"`
}

// DepsTrustRequest asks the renderer to confirm a project's deps.json
// (broadcast when a project with an unconfirmed config is opened).
type DepsTrustRequest struct {
	RootPath string           `json:"rootPath"`
	Deps     []DependencyView `json:"deps"`
}

// DepIndexStats is one dependency source's lexical index status (settings view).
type DepIndexStats struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Files/Symbols/Chunks are the index counts (zero when not built).
	Files    int  `json:"files"`
	Symbols  int  `json:"symbols"`
	Chunks   int  `json:"chunks"`
	Building bool `json:"building"`
	// Indexed reports whether the index has content (false = not built yet or empty).
	Indexed bool `json:"indexed"`
}
