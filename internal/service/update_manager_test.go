package service

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"kugit/internal/updater"
)

// isolateUpdateDir points the updater's state dir at a throwaway
// directory (os.UserConfigDir on Windows reads %AppData%) so the tests
// never touch the developer's real state.json. Returns the update dir.
func isolateUpdateDir(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("APPDATA", root)
	dir, err := updater.UpdateDir()
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func writeState(t *testing.T, dir string, st UpdateStatus) {
	t.Helper()
	data, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func fakeInstaller(t *testing.T, dir, name string) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("fake installer bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

// The reported bug: the persisted row says "ready" for a version the
// running build already is. Recovery must wipe it and clean the cache
// instead of re-confirming "ready" on every launch.
func TestRecoverWipesReadyRowForInstalledTarget(t *testing.T) {
	dir := isolateUpdateDir(t)
	p := fakeInstaller(t, dir, "KuGit-setup-1.1.2.exe")
	writeState(t, dir, UpdateStatus{
		Status:    StatusReady,
		Current:   "1.1.2",
		Latest:    "1.1.2",
		LocalPath: p,
		Info:      &updater.UpdateInfo{Version: "1.1.2"},
	})

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	if st := m.snapshot(); st.Status != StatusIdle {
		t.Fatalf("status = %q, want idle", st.Status)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("installer for the already-installed version should be removed, stat err = %v", err)
	}
	var persisted UpdateStatus
	data, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &persisted); err != nil {
		t.Fatal(err)
	}
	if persisted.Status != StatusIdle {
		t.Fatalf("persisted status = %q, want idle", persisted.Status)
	}
}

// A row written by an older build (persisted Current differs from the
// running version) is wiped on recovery. This check used to be dead code
// because load() overwrote Current with the running version before
// recover() ran.
func TestRecoverWipesRowWrittenByOlderBuild(t *testing.T) {
	dir := isolateUpdateDir(t)
	p := fakeInstaller(t, dir, "KuGit-setup-1.1.2.exe")
	writeState(t, dir, UpdateStatus{
		Status:    StatusReady,
		Current:   "1.1.0",
		Latest:    "1.1.2",
		LocalPath: p,
		Info:      &updater.UpdateInfo{Version: "1.1.2"},
	})

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	if st := m.snapshot(); st.Status != StatusIdle {
		t.Fatalf("status = %q, want idle", st.Status)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("stale cache should be cleaned, stat err = %v", err)
	}
}

// A ready row whose target IS newer than the running build must survive
// recovery: the fake installer fails verification, so the row falls back
// to checked — never to idle.
func TestRecoverKeepsRowForNewerTarget(t *testing.T) {
	dir := isolateUpdateDir(t)
	writeState(t, dir, UpdateStatus{
		Status:    StatusReady,
		Current:   "1.1.2",
		Latest:    "1.1.3",
		LocalPath: filepath.Join(dir, "KuGit-setup-1.1.3.exe"),
		Info:      &updater.UpdateInfo{Version: "1.1.3"},
	})

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	if st := m.snapshot(); st.Status != StatusChecked {
		t.Fatalf("status = %q, want checked (row for a newer target must survive)", st.Status)
	}
}

// startDownload refuses to stage an installer that is not newer than the
// running build — the direct source of the never-clearing ready badge.
func TestStartDownloadRejectsNonNewerTarget(t *testing.T) {
	isolateUpdateDir(t)

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	if _, err := m.startDownload(&updater.UpdateInfo{Version: "1.1.2"}); err == nil {
		t.Fatal("downloading the running version must be rejected")
	}
	if _, err := m.startDownload(&updater.UpdateInfo{Version: "1.1.1"}); err == nil {
		t.Fatal("downloading an older version must be rejected")
	}
}

// noteCheck wipes a stale ready row even when recovery somehow missed it:
// the server answered "no update" for the already-installed target.
func TestNoteCheckWipesStaleReadyRow(t *testing.T) {
	dir := isolateUpdateDir(t)

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	m.mu.Lock()
	m.st = UpdateStatus{
		Status:    StatusReady,
		Current:   "1.1.2",
		Latest:    "1.1.2",
		LocalPath: filepath.Join(dir, "KuGit-setup-1.1.2.exe"),
		Info:      &updater.UpdateInfo{Version: "1.1.2"},
	}
	m.mu.Unlock()

	m.noteCheck(&updater.CheckResult{
		Current:   "1.1.2",
		Latest:    "1.1.2",
		HasUpdate: false,
		Info:      &updater.UpdateInfo{Version: "1.1.2"},
	})
	if st := m.snapshot(); st.Status != StatusIdle {
		t.Fatalf("status = %q, want idle", st.Status)
	}
}

// A ready row for a genuinely newer target is NOT disturbed by noteCheck
// even when the server no longer offers an update (rollback): the
// installer is already downloaded and verified.
func TestNoteCheckKeepsReadyRowForNewerTarget(t *testing.T) {
	dir := isolateUpdateDir(t)

	m := newUpdateManager(UpdaterConfig{Version: "1.1.2"}, nil)
	m.mu.Lock()
	m.statePath = filepath.Join(dir, "state.json")
	m.st = UpdateStatus{
		Status:    StatusReady,
		Current:   "1.1.2",
		Latest:    "1.1.3",
		LocalPath: filepath.Join(dir, "KuGit-setup-1.1.3.exe"),
		Info:      &updater.UpdateInfo{Version: "1.1.3"},
	}
	m.mu.Unlock()

	m.noteCheck(&updater.CheckResult{
		Current:   "1.1.2",
		Latest:    "1.1.2",
		HasUpdate: false,
		Info:      &updater.UpdateInfo{Version: "1.1.2"},
	})
	if st := m.snapshot(); st.Status != StatusReady {
		t.Fatalf("status = %q, want ready (newer target must be kept)", st.Status)
	}
}
