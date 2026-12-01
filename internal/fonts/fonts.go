package fonts

import (
	"encoding/base64"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"

	"golang.org/x/image/font/sfnt"
)

// Fonts lists installed system font families for the settings font picker.
type Fonts struct {
	once     sync.Once
	families []string
	err      error
}

func New() *Fonts { return &Fonts{} }

// FontData is a font file for the WebView to register with @font-face.
type FontData struct {
	Family string `json:"family"`
	Data   string `json:"data"`
	Format string `json:"format"`
}

// Load returns a family's default face for the renderer to register itself.
// User-installed fonts are not always reachable from the WebView's font
// service, and measuring a fallback family gives xterm a wrong cell width.
func (f *Fonts) Load(family string) (FontData, error) {
	name := strings.TrimSpace(family)
	if name == "" || strings.ContainsAny(name, ",\n\r") {
		return FontData{}, errors.New("字体名无效")
	}
	path, err := platformFontFile(name)
	if err != nil {
		return FontData{}, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return FontData{}, err
	}
	if info.Size() <= 0 || info.Size() > 32<<20 {
		return FontData{}, errors.New("字体文件过大")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return FontData{}, err
	}
	format := strings.TrimPrefix(strings.ToLower(filepath.Ext(path)), ".")
	switch format {
	case "ttf":
		format = "truetype"
	case "otf":
		format = "opentype"
	}
	return FontData{
		Family: name,
		Data:   base64.StdEncoding.EncodeToString(data),
		Format: format,
	}, nil
}

// List returns the sorted system font families; the scan runs once and later calls reuse
// the cache.
func (f *Fonts) List() ([]string, error) {
	f.once.Do(func() { f.families, f.err = systemFontFamilies() })
	if f.err != nil {
		return nil, f.err
	}
	out := make([]string, len(f.families))
	copy(out, f.families)
	return out, nil
}

// fontDirs returns the common font directories per platform; missing ones are skipped.
func fontDirs() []string {
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		dirs := []string{
			"/System/Library/Fonts",
			"/System/Library/Fonts/Supplemental",
			"/Library/Fonts",
			"/Network/Library/Fonts",
		}
		if home != "" {
			dirs = append(dirs, filepath.Join(home, "Library/Fonts"))
		}
		return dirs
	case "windows":
		dirs := []string{}
		if root := os.Getenv("SystemRoot"); root != "" {
			dirs = append(dirs, filepath.Join(root, "Fonts"))
		}
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			dirs = append(dirs, filepath.Join(local, "Microsoft", "Windows", "Fonts"))
		}
		return dirs
	default:
		dirs := []string{"/usr/share/fonts", "/usr/local/share/fonts"}
		if home != "" {
			dirs = append(dirs, filepath.Join(home, ".local", "share", "fonts"), filepath.Join(home, ".fonts"))
		}
		return dirs
	}
}

// isFontFile reports whether the file is a font container supported by the sfnt parser.
func isFontFile(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".ttf", ".otf", ".ttc", ".otc", ".dfont":
		return true
	}
	return false
}

// systemFontFamilies prefers the platform font engine (macOS CoreText can see fonts
// registered by resource bundles or user directories); other platforms fall back to scanning
// font files.
func systemFontFamilies() ([]string, error) {
	if families := platformFontFamilies(); len(families) > 0 {
		return cleanFamilies(families), nil
	}
	return scanFontFamilies()
}

// scanFontFamilies walks the font directories and parses each file's family names; a single
// unreadable file is skipped without affecting other fonts.
func scanFontFamilies() ([]string, error) {
	var families []string
	visited := 0
	for _, root := range fontDirs() {
		info, err := os.Stat(root)
		if err != nil || !info.IsDir() {
			continue
		}
		_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil || entry.IsDir() || !isFontFile(entry.Name()) {
				return nil
			}
			visited++
			families = append(families, fontFamilies(path)...)
			return nil
		})
	}
	if len(families) == 0 {
		if visited == 0 {
			return nil, errors.New("没有找到系统字体目录")
		}
		return nil, errors.New("无法读取系统字体列表")
	}
	return cleanFamilies(families), nil
}

// cleanFamilies trims, dedupes and sorts; system private fonts starting with "." are hidden
// from user selection.
func cleanFamilies(names []string) []string {
	seen := make(map[string]string)
	for _, raw := range names {
		name := strings.TrimSpace(raw)
		if name == "" || strings.HasPrefix(name, ".") {
			continue
		}
		key := strings.ToLower(name)
		if _, ok := seen[key]; !ok {
			seen[key] = name
		}
	}
	families := make([]string, 0, len(seen))
	for _, name := range seen {
		families = append(families, name)
	}
	sort.Slice(families, func(i, j int) bool {
		return strings.ToLower(families[i]) < strings.ToLower(families[j])
	})
	return families
}

// fontFamilies reads the family names of all faces in a font file. It prefers the
// typographic family so different weights of the same family collapse into one entry.
func fontFamilies(path string) []string {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	collection, err := sfnt.ParseCollectionReaderAt(f)
	if err != nil {
		return nil
	}
	var families []string
	var buf sfnt.Buffer
	for i, n := 0, collection.NumFonts(); i < n; i++ {
		font, err := collection.Font(i)
		if err != nil {
			continue
		}
		if name := familyName(font, &buf); name != "" {
			families = append(families, name)
		}
	}
	return families
}

func familyName(font *sfnt.Font, buf *sfnt.Buffer) string {
	for _, id := range []sfnt.NameID{sfnt.NameIDTypographicFamily, sfnt.NameIDFamily} {
		name, err := font.Name(buf, id)
		if err != nil {
			continue
		}
		name = strings.TrimSpace(name)
		if name != "" && !strings.HasPrefix(name, ".") {
			return name
		}
	}
	return ""
}
