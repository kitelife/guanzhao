// Package embedlocal installs and supervises a local llama.cpp embedding server.
//
// The package is self-contained on purpose: it does not import the app package and
// only depends on the standard library. Design rationale and trade-offs live in
// docs/adr/ADR-7-embedding-runtime-and-model.md.
package embedlocal

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

const (
	// EnvRuntimePath points at a pre-installed llama-server binary.
	EnvRuntimePath = "GUANZHAO_EMBED_RUNTIME"
	// EnvModelPath points at a pre-installed GGUF model.
	EnvModelPath = "GUANZHAO_EMBED_MODEL"
	// EnvManifestPath points at an install manifest (see Manifest).
	EnvManifestPath = "GUANZHAO_EMBED_MANIFEST"

	// DefaultModelID is the vector identity recorded in the index. The "@dims"
	// suffix is intentional: changing MRL truncation must invalidate old vectors.
	DefaultModelID = "qwen3-embedding-0.6b@512"
	// DefaultDims is the MRL truncation width stored per vector.
	DefaultDims = 512
	// DefaultQueryInstruction is injected before search queries (never documents).
	DefaultQueryInstruction = "Given a question about a codebase, retrieve the most relevant code"

	defaultContextSize = 4096
	defaultBatchSize   = 2048
	defaultUBatchSize  = 512
)

var versionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// Artifact is one downloadable file for a single platform.
type Artifact struct {
	URL     string `json:"url"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size,omitempty"`
	Archive string `json:"archive,omitempty"` // "" (raw file) or "zip"
}

// RuntimeSpec describes the llama-server runtime.
type RuntimeSpec struct {
	Version        string              `json:"version,omitempty"`
	Archive        string              `json:"archive,omitempty"` // default archive type for platforms
	Binary         string              `json:"binary"`            // e.g. "llama-server"
	Pooling        string              `json:"pooling,omitempty"`
	EmbedNormalize int                 `json:"embdNormalize,omitempty"`
	ContextSize    int                 `json:"contextSize,omitempty"`
	BatchSize      int                 `json:"batchSize,omitempty"`
	UBatchSize     int                 `json:"ubatchSize,omitempty"`
	ExtraArgs      []string            `json:"args,omitempty"`
	Platforms      map[string]Artifact `json:"platforms"`
}

// ModelSpec describes the GGUF embedding model.
type ModelSpec struct {
	// ID is the stable vector identity stored next to every embedding.
	ID         string `json:"id"`
	File       string `json:"file"`
	Dims       int    `json:"dims"`
	NativeDims int    `json:"nativeDims,omitempty"`
	URL        string `json:"url"`
	SHA256     string `json:"sha256"`
	Size       int64  `json:"size,omitempty"`
}

// Manifest pins runtime and model artifacts for one install version.
//
// Example:
//
//	{
//	  "version": "qwen3-embedding-0.6b-q8",
//	  "runtime": {
//	    "binary": "llama-server",
//	    "pooling": "last",
//	    "platforms": {
//	      "darwin-arm64": {"url": "https://…/llama.zip", "sha256": "…", "archive": "zip"}
//	    }
//	  },
//	  "model": {
//	    "id": "qwen3-embedding-0.6b@512",
//	    "file": "Qwen3-Embedding-0.6B-Q8_0.gguf",
//	    "dims": 512,
//	    "nativeDims": 1024,
//	    "url": "https://…/Qwen3-Embedding-0.6B-Q8_0.gguf",
//	    "sha256": "…"
//	  }
//	}
type Manifest struct {
	Version          string      `json:"version"`
	Runtime          RuntimeSpec `json:"runtime"`
	Model            ModelSpec   `json:"model"`
	QueryInstruction string      `json:"queryInstruction,omitempty"`
}

// PlatformKey returns the manifest key for the running platform (GOOS-GOARCH).
func PlatformKey() string {
	return runtime.GOOS + "-" + runtime.GOARCH
}

// LoadManifest reads and validates a manifest file.
func LoadManifest(path string) (*Manifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读取 embedding manifest 失败：%w", err)
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("解析 embedding manifest 失败：%w", err)
	}
	if err := m.Validate(); err != nil {
		return nil, err
	}
	return &m, nil
}

func findManifest(dataDir, explicit string) (*Manifest, error) {
	path := expandPath(explicit)
	if path == "" && dataDir != "" {
		candidate := filepath.Join(dataDir, "manifest.json")
		if _, err := os.Stat(candidate); err == nil {
			path = candidate
		}
	}
	if path == "" {
		return nil, nil
	}
	return LoadManifest(path)
}

// Validate checks the fields needed to install and launch the current platform.
func (m *Manifest) Validate() error {
	if !versionPattern.MatchString(m.Version) {
		return fmt.Errorf("manifest.version 非法：%q", m.Version)
	}
	if m.Model.ID == "" {
		return fmt.Errorf("manifest.model.id 不能为空")
	}
	if m.Model.Dims <= 0 {
		return fmt.Errorf("manifest.model.dims 必须大于 0")
	}
	if m.Model.NativeDims > 0 && m.Model.NativeDims < m.Model.Dims {
		return fmt.Errorf("manifest.model.nativeDims 不能小于 dims")
	}
	if !safeFileName(m.Model.File) {
		return fmt.Errorf("manifest.model.file 非法：%q", m.Model.File)
	}
	if m.Model.URL == "" {
		return fmt.Errorf("manifest.model.url 不能为空")
	}
	if !validSHA256(m.Model.SHA256) {
		return fmt.Errorf("manifest.model.sha256 非法")
	}
	if !safeFileName(m.Runtime.Binary) {
		return fmt.Errorf("manifest.runtime.binary 非法：%q", m.Runtime.Binary)
	}
	if err := validArchive(m.Runtime.Archive); err != nil {
		return err
	}
	artifact, err := m.RuntimeArtifact()
	if err != nil {
		return err
	}
	if artifact.URL == "" {
		return fmt.Errorf("manifest 中 %s 的运行时缺少 url", PlatformKey())
	}
	if !validSHA256(artifact.SHA256) {
		return fmt.Errorf("manifest 中 %s 的运行时 sha256 非法", PlatformKey())
	}
	if err := validArchive(artifact.Archive); err != nil {
		return err
	}
	return nil
}

// RuntimeArtifact returns the runtime artifact for the running platform.
func (m *Manifest) RuntimeArtifact() (Artifact, error) {
	key := PlatformKey()
	artifact, ok := m.Runtime.Platforms[key]
	if !ok {
		return Artifact{}, fmt.Errorf("manifest 未提供当前平台 %s 的运行时", key)
	}
	return artifact, nil
}

func (m *Manifest) runtimeArchive(artifact Artifact) string {
	if artifact.Archive != "" {
		return artifact.Archive
	}
	return m.Runtime.Archive
}

func runtimeBinaryName(m *Manifest) string {
	name := filepath.Base(m.Runtime.Binary)
	if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(name), ".exe") {
		name += ".exe"
	}
	return name
}

func validArchive(archive string) error {
	switch archive {
	case "", "zip":
		return nil
	default:
		return fmt.Errorf("不支持的压缩格式 %q（目前支持 zip 或裸文件）", archive)
	}
}

func validSHA256(sum string) bool {
	if len(sum) != 64 {
		return false
	}
	for _, r := range sum {
		switch {
		case r >= '0' && r <= '9':
		case r >= 'a' && r <= 'f':
		case r >= 'A' && r <= 'F':
		default:
			return false
		}
	}
	return true
}

func safeFileName(name string) bool {
	return name != "" && name != "." && name != ".." && filepath.Base(name) == name
}

// expandPath expands a leading "~" so paths copied from a shell work unchanged.
func expandPath(path string) string {
	path = strings.TrimSpace(path)
	if path == "" || !strings.HasPrefix(path, "~") {
		return path
	}
	if path != "~" && !strings.HasPrefix(path, "~/") && !strings.HasPrefix(path, `~\`) {
		return path
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return path
	}
	if path == "~" {
		return home
	}
	return filepath.Join(home, path[2:])
}
