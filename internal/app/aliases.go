package app

// Type aliases used by the application layer. Domain DTOs live in internal/model so that
// subpackages (index, lsp, notes, …) can share them without importing this package; the
// aliases below keep the binding layer's vocabulary, and therefore the generated
// TypeScript names, stable.

import (
	"dev.guanzhao.app/internal/embedding"
	"dev.guanzhao.app/internal/fonts"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/llm"
	"dev.guanzhao.app/internal/lsp"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/notes"
	"dev.guanzhao.app/internal/prefs"
	"dev.guanzhao.app/internal/workspace"
)

type (
	Position         = model.Position
	Range            = model.Range
	FileNode         = model.FileNode
	TextDocument     = model.TextDocument
	FileChange       = model.FileChange
	WorkspaceChanges = model.WorkspaceChanges
	TextSearchMatch  = model.TextSearchMatch
	TextSearchResult = model.TextSearchResult
	SymbolNode       = model.SymbolNode
	IndexProgress    = model.IndexProgress
	IndexStats       = model.IndexStats
	NoteAnchor       = model.NoteAnchor
	CodeNote         = model.CodeNote
	NoteCreateInput  = model.NoteCreateInput
	NoteUpdateInput  = model.NoteUpdateInput

	AskScope        = model.AskScope
	AskRequest      = model.AskRequest
	AskResult       = model.AskResult
	ChatStreamEvent = model.ChatStreamEvent
	SessionMeta     = model.SessionMeta
	StoredMessage   = model.StoredMessage
	ReplayToolCall  = model.ReplayToolCall
	ReplayMessage   = model.ReplayMessage
	ReplayUsage     = model.ReplayUsage
	SessionReplay   = model.SessionReplay
	HoverInfo       = model.HoverInfo
	LocationRef     = model.LocationRef
	DiagnosticInfo  = model.DiagnosticInfo
	LspServerStatus = model.LspServerStatus
	InstallResult   = model.InstallResult
	OpenResult      = model.OpenResult
	GitRepoInfo     = model.GitRepoInfo
	GitCommit       = model.GitCommit

	ReadingProjectState = model.ReadingProjectState

	FontConfig          = model.FontConfig
	FontConfigPatch     = model.FontConfigPatch
	ProviderConfig      = model.ProviderConfig
	ProviderConfigPatch = model.ProviderConfigPatch
	ProviderTestInput   = model.ProviderTestInput
	TestResult          = model.TestResult
	ContextProviderInfo = model.ContextProviderInfo

	EmbeddingConfigView  = model.EmbeddingConfigView
	EmbeddingConfigPatch = model.EmbeddingConfigPatch
	EmbeddingTestInput   = model.EmbeddingTestInput
	EmbeddingTestResult  = model.EmbeddingTestResult
	EmbeddingPrefs       = model.EmbeddingPrefs
	ProviderPrefs        = model.ProviderPrefs

	TerminalConfig      = model.TerminalConfig
	TerminalConfigPatch = model.TerminalConfigPatch
	TerminalStatus      = model.TerminalStatus
	TerminalFrame       = model.TerminalFrame

	DependencyConfig = model.DependencyConfig
	DependencyView   = model.DependencyView
	ProjectDepsView  = model.ProjectDepsView
	DepsTrustRequest = model.DepsTrustRequest
	DepIndexStats    = model.DepIndexStats
)

type (
	Workspace         = workspace.Workspace
	Notes             = notes.Notes
	Preferences       = prefs.Preferences
	Index             = index.Index
	Lsp               = lsp.Lsp
	Fonts             = fonts.Fonts
	LLMEngine         = llm.LLMEngine
	LLMMessage        = llm.LLMMessage
	LLMToolCall       = llm.LLMToolCall
	LLMUsage          = llm.LLMUsage
	StreamCallbacks   = llm.StreamCallbacks
	ToolSpec          = llm.ToolSpec
	EmbeddingProvider = embedding.EmbeddingProvider
	indexSymbol       = index.Symbol
	SearchHit         = index.SearchHit
)

// Preference enumerations shared with the settings layer.
const (
	ThemeDark        = prefs.ThemeDark
	ModeManagedLocal = prefs.ModeManagedLocal
)
