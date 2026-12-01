//go:build !darwin || (!amd64 && !arm64)

package fonts

import "errors"

func platformFontFile(family string) (string, error) {
	return "", errors.New("当前系统不支持从字体库读取文件")
}
