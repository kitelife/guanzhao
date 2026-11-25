//go:build !(darwin && (amd64 || arm64))

package fonts

// platformFontFamilies has no native font engine to call on this platform; the directory
// scan in fonts.go covers the remaining platforms.
func platformFontFamilies() []string { return nil }
