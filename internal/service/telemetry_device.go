package service

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
)

// TelemetryDeviceID returns the persistent random ID for this user's installation.
// legacyID allows the client to retain its existing anonymous statistics identity.
func (s *RepoService) TelemetryDeviceID(legacyID string) (string, error) {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		var err error
		base, err = os.UserCacheDir()
		if err != nil {
			return "", err
		}
	}
	return loadDeviceID(filepath.Join(base, "KuGit", "device-id"), legacyID)
}

func validDeviceID(id string) bool {
	_, err := uuid.Parse(id)
	return len(id) == 36 && err == nil
}

// Publish a complete file atomically; concurrent app processes share the winner's ID.
func loadDeviceID(path, legacyID string) (string, error) {
	read := func() (string, error) {
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		id := strings.TrimSpace(string(data))
		if !validDeviceID(id) {
			return "", fmt.Errorf("invalid telemetry device ID file")
		}
		return id, nil
	}
	if id, err := read(); err == nil {
		return id, nil
	} else if !os.IsNotExist(err) {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	id := legacyID
	if !validDeviceID(id) {
		id = uuid.NewString()
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".device-id-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.WriteString(id + "\n")
	closeErr := f.Close()
	if writeErr != nil {
		return "", writeErr
	}
	if closeErr != nil {
		return "", closeErr
	}
	if err := os.Link(f.Name(), path); err != nil {
		if os.IsExist(err) {
			return read()
		}
		return "", err
	}
	return id, nil
}
