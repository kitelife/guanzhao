package embedlocal

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Install describes the resolved runtime and model files.
type Install struct {
	Dir         string
	RuntimePath string
	ModelPath   string
	ModelID     string
	Dims        int
	Version     string
}

// Installer downloads and verifies runtime/model artifacts.
//
// The zero value is usable; Client defaults to http.DefaultClient (which honors
// HTTP_PROXY) and progress reporting is disabled.
type Installer struct {
	Client          *http.Client
	Progress        func(downloaded, total int64)
	DisableDownload bool
}

// Ensure makes sure the runtime binary and the model file exist under
// dataDir/<manifest.version>, downloading and verifying them when needed.
//
// Files are only renamed into place after the sha256 check succeeded, so a
// non-empty destination file is always a complete one.
func (in *Installer) Ensure(ctx context.Context, m *Manifest, dataDir string) (Install, error) {
	if dataDir == "" {
		return Install{}, errors.New("embedlocal: 未配置组件目录")
	}
	if err := m.Validate(); err != nil {
		return Install{}, err
	}
	dir := filepath.Join(dataDir, m.Version)
	out := Install{
		Dir:         dir,
		RuntimePath: filepath.Join(dir, runtimeBinaryName(m)),
		ModelPath:   filepath.Join(dir, m.Model.File),
		ModelID:     m.Model.ID,
		Dims:        m.Model.Dims,
		Version:     m.Version,
	}
	if fileReady(out.RuntimePath) && fileReady(out.ModelPath) {
		return out, nil
	}
	if in.DisableDownload {
		return Install{}, fmt.Errorf(
			"本地 embedding 组件未安装：请将 llama-server 与 %s 放入 %s，或启用下载",
			m.Model.File, dir)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Install{}, fmt.Errorf("创建组件目录失败：%w", err)
	}

	if !fileReady(out.RuntimePath) {
		artifact, err := m.RuntimeArtifact()
		if err != nil {
			return Install{}, err
		}
		tmp := filepath.Join(dir, ".runtime-download")
		if err := in.fetch(ctx, artifact.URL, artifact.SHA256, artifact.Size, tmp); err != nil {
			return Install{}, fmt.Errorf("下载 embedding 运行时失败：%w", err)
		}
		switch in.runtimeArchive(m, artifact) {
		case "zip":
			if err := extractZipMember(tmp, runtimeBinaryName(m), out.RuntimePath); err != nil {
				_ = os.Remove(tmp)
				return Install{}, err
			}
			_ = os.Remove(tmp)
		default:
			if err := os.Rename(tmp, out.RuntimePath); err != nil {
				_ = os.Remove(tmp)
				return Install{}, fmt.Errorf("安装 embedding 运行时失败：%w", err)
			}
		}
		if err := os.Chmod(out.RuntimePath, 0o755); err != nil {
			return Install{}, fmt.Errorf("设置运行时权限失败：%w", err)
		}
	}

	if !fileReady(out.ModelPath) {
		tmp := filepath.Join(dir, ".model-download")
		if err := in.fetch(ctx, m.Model.URL, m.Model.SHA256, m.Model.Size, tmp); err != nil {
			return Install{}, fmt.Errorf("下载 embedding 模型失败：%w", err)
		}
		if err := os.Rename(tmp, out.ModelPath); err != nil {
			_ = os.Remove(tmp)
			return Install{}, fmt.Errorf("安装 embedding 模型失败：%w", err)
		}
		if err := os.Chmod(out.ModelPath, 0o644); err != nil {
			return Install{}, fmt.Errorf("设置模型权限失败：%w", err)
		}
	}
	return out, nil
}

func (in *Installer) runtimeArchive(m *Manifest, artifact Artifact) string {
	if artifact.Archive != "" {
		return artifact.Archive
	}
	return m.Runtime.Archive
}

func (in *Installer) fetch(ctx context.Context, url, wantSHA string, size int64, dest string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	client := in.Client
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		detail, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("HTTP %d %s", res.StatusCode, strings.TrimSpace(string(detail)))
	}

	part := dest + ".part"
	_ = os.Remove(part)
	file, err := os.Create(part)
	if err != nil {
		return err
	}
	hasher := sha256.New()
	writers := []io.Writer{file, hasher}
	if in.Progress != nil {
		writers = append(writers, &progressWriter{fn: in.Progress, total: size})
	}
	written, copyErr := io.Copy(io.MultiWriter(writers...), res.Body)
	closeErr := file.Close()
	if copyErr != nil {
		_ = os.Remove(part)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(part)
		return closeErr
	}
	got := hex.EncodeToString(hasher.Sum(nil))
	if !strings.EqualFold(got, wantSHA) {
		_ = os.Remove(part)
		return fmt.Errorf("sha256 校验失败：期望 %s，实际 %s", wantSHA, got)
	}
	if size > 0 && written != size {
		_ = os.Remove(part)
		return fmt.Errorf("下载大小不匹配：期望 %d 字节，实际 %d 字节", size, written)
	}
	if err := os.Rename(part, dest); err != nil {
		_ = os.Remove(part)
		return err
	}
	return nil
}

func extractZipMember(zipPath, member, dest string) error {
	reader, err := zip.OpenReader(zipPath)
	if err != nil {
		return fmt.Errorf("无法读取运行时压缩包：%w", err)
	}
	defer reader.Close()
	for _, entry := range reader.File {
		if !safeArchivePath(entry.Name) {
			return fmt.Errorf("压缩包包含非法路径：%s", entry.Name)
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		if filepath.Base(entry.Name) != member {
			continue
		}
		if entry.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("压缩包中的 %s 是符号链接", entry.Name)
		}
		src, err := entry.Open()
		if err != nil {
			return fmt.Errorf("读取压缩包成员失败：%w", err)
		}
		tmp := dest + ".tmp"
		dst, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
		if err != nil {
			_ = src.Close()
			return fmt.Errorf("写入运行时失败：%w", err)
		}
		_, copyErr := io.Copy(dst, src)
		_ = src.Close()
		closeErr := dst.Close()
		if copyErr != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("解压运行时失败：%w", copyErr)
		}
		if closeErr != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("解压运行时失败：%w", closeErr)
		}
		if err := os.Rename(tmp, dest); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("安装运行时失败：%w", err)
		}
		return nil
	}
	return fmt.Errorf("压缩包中未找到 %s", member)
}

type progressWriter struct {
	fn    func(downloaded, total int64)
	total int64
	n     int64
}

func (w *progressWriter) Write(p []byte) (int, error) {
	w.n += int64(len(p))
	w.fn(w.n, w.total)
	return len(p), nil
}

func safeArchivePath(name string) bool {
	if name == "" || strings.HasPrefix(name, "/") || strings.HasPrefix(name, `\`) {
		return false
	}
	if filepath.IsAbs(name) || filepath.VolumeName(name) != "" {
		return false
	}
	fields := strings.FieldsFunc(name, func(r rune) bool { return r == '/' || r == '\\' })
	for _, field := range fields {
		if field == ".." {
			return false
		}
	}
	return true
}

func fileReady(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Size() > 0
}
