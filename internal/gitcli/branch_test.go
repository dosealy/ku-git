package gitcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func initBranchTestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("init", "-b", "main")
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "file.txt")
	run("commit", "-m", "init")
	return dir
}

// Regression test: the HEAD column in `for-each-ref --format=...%(HEAD)` is a
// meaningful single space for every non-current branch. A prior version of
// ListLocalBranches ran strings.TrimSpace over the whole command output
// before splitting into lines, which ate that trailing "\t \n" off the last
// record — silently dropping the alphabetically-last branch whenever it
// wasn't the currently checked-out one.
func TestListLocalBranchesLastAlphabeticalNotHead(t *testing.T) {
	dir := initBranchTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	// "zzz-last" sorts after "main" and is not HEAD — exactly the case that
	// tripped the bug.
	if _, err := r.Run(ctx, dir, "branch", "zzz-last"); err != nil {
		t.Fatalf("git branch zzz-last failed: %v", err)
	}

	branches, err := r.ListLocalBranches(ctx, dir)
	if err != nil {
		t.Fatalf("ListLocalBranches() error = %v", err)
	}

	names := make(map[string]bool)
	for _, b := range branches {
		names[b.Name] = true
	}
	if !names["main"] {
		t.Error("ListLocalBranches() missing 'main'")
	}
	if !names["zzz-last"] {
		t.Errorf("ListLocalBranches() missing 'zzz-last' (the alphabetically-last, non-HEAD branch) — got %+v", branches)
	}
}

func TestListLocalBranchesMarksHead(t *testing.T) {
	dir := initBranchTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	if _, err := r.Run(ctx, dir, "branch", "aaa-first"); err != nil {
		t.Fatalf("git branch aaa-first failed: %v", err)
	}

	branches, err := r.ListLocalBranches(ctx, dir)
	if err != nil {
		t.Fatalf("ListLocalBranches() error = %v", err)
	}
	if len(branches) != 2 {
		t.Fatalf("len(branches) = %d, want 2: %+v", len(branches), branches)
	}
	for _, b := range branches {
		switch b.Name {
		case "main":
			if !b.IsHead {
				t.Error("main should be marked IsHead=true")
			}
		case "aaa-first":
			if b.IsHead {
				t.Error("aaa-first should be marked IsHead=false")
			}
		default:
			t.Errorf("unexpected branch %q", b.Name)
		}
	}
}

// Regression test: git's %(refname:short) format abbreviates
// "refs/remotes/origin/HEAD" down to just "origin" (no "/HEAD" suffix
// survives), so a filter written against the short form never matches it —
// letting a fake "origin" branch entry leak into the list. The fix reads
// %(refname) (full) and strips the "refs/remotes/" prefix itself instead.
func TestListRemoteTrackingBranchesExcludesHeadRef(t *testing.T) {
	dir := initBranchTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("remote", "add", "origin", bareDir)
	run("push", "origin", "main")
	// Deterministically create refs/remotes/origin/HEAD regardless of the
	// installed git version's auto-set-head-on-fetch behavior.
	run("remote", "set-head", "origin", "main")

	branches, err := r.ListRemoteTrackingBranches(ctx, dir)
	if err != nil {
		t.Fatalf("ListRemoteTrackingBranches() error = %v", err)
	}
	if len(branches) != 1 || branches[0] != "origin/main" {
		t.Errorf("ListRemoteTrackingBranches() = %v, want exactly [\"origin/main\"] (HEAD ref must be excluded)", branches)
	}
}
