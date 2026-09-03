package watcher

import (
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestWatchDebouncesBurstOfEvents(t *testing.T) {
	repoDir := t.TempDir()
	gitDir := filepath.Join(repoDir, ".git")
	if err := os.MkdirAll(filepath.Join(gitDir, "refs", "heads"), 0o755); err != nil {
		t.Fatal(err)
	}
	headPath := filepath.Join(gitDir, "HEAD")
	if err := os.WriteFile(headPath, []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	var callCount int32
	var lastPath string
	stop, err := Watch(repoDir, func(path string) {
		atomic.AddInt32(&callCount, 1)
		lastPath = path
	})
	if err != nil {
		t.Fatalf("Watch() error = %v", err)
	}
	defer stop()

	// Simulate the burst of writes a single logical git operation produces
	// (e.g. index.lock create/write/rename/delete).
	for i := 0; i < 5; i++ {
		if err := os.WriteFile(headPath, []byte("ref: refs/heads/main\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Should not have fired yet — still within the debounce window.
	if got := atomic.LoadInt32(&callCount); got != 0 {
		t.Errorf("callCount = %d before debounce window elapsed, want 0", got)
	}

	time.Sleep(debounceInterval + 200*time.Millisecond)

	if got := atomic.LoadInt32(&callCount); got != 1 {
		t.Errorf("callCount = %d after debounce window, want exactly 1 (burst should collapse to one call)", got)
	}
	if lastPath != repoDir {
		t.Errorf("onChange path = %q, want %q", lastPath, repoDir)
	}
}

func TestWatchStopStopsFiringEvents(t *testing.T) {
	repoDir := t.TempDir()
	gitDir := filepath.Join(repoDir, ".git")
	if err := os.MkdirAll(gitDir, 0o755); err != nil {
		t.Fatal(err)
	}
	headPath := filepath.Join(gitDir, "HEAD")
	if err := os.WriteFile(headPath, []byte("initial"), 0o644); err != nil {
		t.Fatal(err)
	}

	var callCount int32
	stop, err := Watch(repoDir, func(string) { atomic.AddInt32(&callCount, 1) })
	if err != nil {
		t.Fatalf("Watch() error = %v", err)
	}
	stop()

	if err := os.WriteFile(headPath, []byte("changed after stop"), 0o644); err != nil {
		t.Fatal(err)
	}
	time.Sleep(debounceInterval + 200*time.Millisecond)

	if got := atomic.LoadInt32(&callCount); got != 0 {
		t.Errorf("callCount = %d after stop(), want 0", got)
	}
}
