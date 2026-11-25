package embedlocal

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

type zipEntry struct {
	name    string
	content string
}

func zipBytes(t *testing.T, entries []zipEntry) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	for _, entry := range entries {
		w, err := writer.Create(entry.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(entry.content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestInstallerDownloadsAndExtracts(t *testing.T) {
	model := []byte("gguf-model-bytes")
	archive := zipBytes(t, []zipEntry{
		{"llama-b1/llama-server", "#!/bin/sh\necho ok\n"},
		{"llama-b1/README.md", "readme"},
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/runtime.zip":
			_, _ = w.Write(archive)
		case "/model.gguf":
			_, _ = w.Write(model)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	manifest := testManifest()
	artifact := manifest.Runtime.Platforms[PlatformKey()]
	artifact.URL = server.URL + "/runtime.zip"
	artifact.SHA256 = sha256Hex(archive)
	artifact.Size = int64(len(archive))
	manifest.Runtime.Platforms[PlatformKey()] = artifact
	manifest.Model.URL = server.URL + "/model.gguf"
	manifest.Model.SHA256 = sha256Hex(model)
	manifest.Model.Size = int64(len(model))

	var progressBytes int64
	installer := &Installer{Progress: func(downloaded, total int64) {
		progressBytes = downloaded
		if total <= 0 {
			t.Errorf("expected known total, got %d", total)
		}
	}}
	install, err := installer.Ensure(context.Background(), manifest, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(install.ModelPath); err != nil || !bytes.Equal(got, model) {
		t.Fatalf("model not installed: %v", err)
	}
	runtimeData, err := os.ReadFile(install.RuntimePath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(runtimeData), "echo ok") {
		t.Fatalf("unexpected runtime content: %q", runtimeData)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(install.RuntimePath)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode()&0o111 == 0 {
			t.Fatalf("runtime is not executable: %v", info.Mode())
		}
	}
	if progressBytes != int64(len(model)) {
		t.Fatalf("progress not reported, got %d", progressBytes)
	}
}

func TestInstallerRejectsChecksumMismatch(t *testing.T) {
	archive := zipBytes(t, []zipEntry{{"llama-server", "bin"}})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("tampered"))
	}))
	defer server.Close()

	manifest := testManifest()
	artifact := manifest.Runtime.Platforms[PlatformKey()]
	artifact.URL = server.URL + "/runtime.zip"
	artifact.SHA256 = sha256Hex(archive)
	manifest.Runtime.Platforms[PlatformKey()] = artifact

	_, err := (&Installer{}).Ensure(context.Background(), manifest, t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "sha256 校验失败") {
		t.Fatalf("expected checksum error, got %v", err)
	}
}

func TestInstallerRejectsZipSlip(t *testing.T) {
	archive := zipBytes(t, []zipEntry{
		{"../evil", "x"},
		{"llama-server", "bin"},
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(archive)
	}))
	defer server.Close()

	manifest := testManifest()
	artifact := manifest.Runtime.Platforms[PlatformKey()]
	artifact.URL = server.URL + "/runtime.zip"
	artifact.SHA256 = sha256Hex(archive)
	manifest.Runtime.Platforms[PlatformKey()] = artifact

	_, err := (&Installer{}).Ensure(context.Background(), manifest, t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "非法路径") {
		t.Fatalf("expected zip-slip rejection, got %v", err)
	}
}

func TestInstallerUsesPreinstalledFiles(t *testing.T) {
	manifest := testManifest()
	dataDir := t.TempDir()
	dir := filepath.Join(dataDir, manifest.Version)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, runtimeBinaryName(manifest)), []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, manifest.Model.File), []byte("model"), 0o644); err != nil {
		t.Fatal(err)
	}
	install, err := (&Installer{DisableDownload: true}).Ensure(context.Background(), manifest, dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if install.ModelID != manifest.Model.ID {
		t.Fatalf("unexpected model id: %s", install.ModelID)
	}
}

func TestInstallerOfflineMissingFiles(t *testing.T) {
	_, err := (&Installer{DisableDownload: true}).Ensure(context.Background(), testManifest(), t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "未安装") {
		t.Fatalf("expected offline error, got %v", err)
	}
}
