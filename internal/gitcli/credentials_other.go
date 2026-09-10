//go:build !windows

package gitcli

import "fmt"

// 非视窗平台占位：应用当前仅面向 Windows（wails build 目标），
// 这里保持包可编译，实际调用会返回错误。
func encryptSecret(plain string) (string, error) {
	return "", fmt.Errorf("credential encryption is not supported on this platform")
}

func decryptSecret(encoded string) (string, error) {
	return "", fmt.Errorf("credential decryption is not supported on this platform")
}
