package service

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestDeviceIDPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "KuGit", "device-id")
	legacy := "89ec8f2e-694d-4a79-9159-635933f36bd8"
	id, err := loadDeviceID(path, legacy)
	if err != nil || id != legacy {
		t.Fatalf("migration: %q, %v", id, err)
	}
	id, err = loadDeviceID(path, "")
	if err != nil || id != legacy {
		t.Fatalf("reload: %q, %v", id, err)
	}
	if err := os.WriteFile(path, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadDeviceID(path, ""); err == nil {
		t.Fatal("corrupt ID must not silently create a new identity")
	}
}

func TestDeviceIDConcurrentCreation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "KuGit", "device-id")
	var wg sync.WaitGroup
	ids := make(chan string, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id, err := loadDeviceID(path, "invalid legacy ID")
			if err != nil {
				t.Error(err)
				return
			}
			ids <- id
		}()
	}
	wg.Wait()
	close(ids)
	want := ""
	for id := range ids {
		if !validDeviceID(id) {
			t.Fatalf("invalid generated ID: %q", id)
		}
		if want != "" && want != id {
			t.Fatalf("concurrent callers received different IDs")
		}
		want = id
	}
}
