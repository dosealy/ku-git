//go:build windows

package gitcli

import (
	"encoding/base64"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// encryptSecret protects plaintext with Windows DPAPI (scope: current
// user). The ciphertext is tied to this user account on this machine,
// so the credentials.json file cannot be replayed elsewhere - the same
// guarantee Windows Credential Manager gives, without depending on
// GCM being installed.
func encryptSecret(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	data := []byte(plain)
	in := &windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var out windows.DataBlob
	if err := windows.CryptProtectData(in, nil, nil, 0, nil, 0, &out); err != nil {
		return "", fmt.Errorf("CryptProtectData: %w", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	cipher := unsafe.Slice(out.Data, out.Size)
	return base64.StdEncoding.EncodeToString(cipher), nil
}

// decryptSecret reverses encryptSecret; a DPAPI failure (different
// user, different machine, corrupted entry) surfaces as an error the
// caller can show.
func decryptSecret(encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	cipher, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", fmt.Errorf("base64: %w", err)
	}
	in := &windows.DataBlob{Size: uint32(len(cipher)), Data: &cipher[0]}
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(in, nil, nil, 0, nil, 0, &out); err != nil {
		return "", fmt.Errorf("CryptUnprotectData: %w", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return string(unsafe.Slice(out.Data, out.Size)), nil
}
