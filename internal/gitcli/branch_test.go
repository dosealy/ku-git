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

// The HEAD column in `for-each-ref --format=...%(HEAD)` is a meaningful
// single space for every non-current branch. ListLocalBranches must keep the
// alphabetically-last branch even when it isn't the checked-out one (its
// trailing "\t \n" must not be trimmed away).
func TestListLocalBranchesLastAlphabeticalNotHead(t *testing.T) {
	dir := initBranchTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	// "zzz-last" sorts after "main" and is not HEAD: the last record carries
	// the blank HEAD column.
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

// git's %(refname:short) abbreviates "refs/remotes/origin/HEAD" down to just
// "origin" (no "/HEAD" suffix), so the symbolic HEAD ref must be detected via
// the full refname; no fake "origin" branch entry may appear in the list.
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

// BranchAheadBehind's single-call path must agree with the step-by-step
// lookup in every state the multi-repo list can meet.
func TestBranchAheadBehindStates(t *testing.T) {
	bare := t.TempDir()
	dir := t.TempDir()
	git := func(d string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = d
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	commit := func(d, msg string) { git(d, "commit", "--allow-empty", "-m", msg) }

	r := NewRunner("")
	ctx := context.Background()
	// compareSteps is turned off where the general lookup is known to be
	// wrong: `rev-parse --abbrev-ref HEAD` reports "heads/topic" when a tag
	// with the branch's name exists.
	compareSteps := true
	check := func(name, wantBranch, wantUpstream string, wantAhead, wantBehind int) {
		t.Helper()
		b, u, a, bh, err := r.BranchAheadBehind(ctx, dir)
		if err != nil {
			t.Fatalf("%s: BranchAheadBehind error = %v", name, err)
		}
		if b != wantBranch || u != wantUpstream || a != wantAhead || bh != wantBehind {
			t.Errorf("%s: got (%q, %q, %d, %d), want (%q, %q, %d, %d)",
				name, b, u, a, bh, wantBranch, wantUpstream, wantAhead, wantBehind)
		}
		if !compareSteps {
			return
		}
		// The general lookup must give the same answer.
		sb, su, sa, sbh, serr := r.branchAheadBehindSteps(ctx, dir)
		if serr != nil || sb != b || su != u || sa != a || sbh != bh {
			t.Errorf("%s: step lookup = (%q, %q, %d, %d, %v), fast path = (%q, %q, %d, %d)",
				name, sb, su, sa, sbh, serr, b, u, a, bh)
		}
	}

	git(bare, "init", "--bare", "-b", "main")
	git(dir, "init", "-b", "main")

	// Unborn branch: no commit yet.
	b, u, a, bh, err := r.BranchAheadBehind(ctx, dir)
	if err != nil || b != "main" || u != "" || a != 0 || bh != 0 {
		t.Errorf("unborn: got (%q, %q, %d, %d, %v), want (main, \"\", 0, 0, nil)", b, u, a, bh, err)
	}

	commit(dir, "one")
	check("no upstream", "main", "", 0, 0)

	git(dir, "remote", "add", "origin", bare)
	git(dir, "push", "-u", "origin", "main")
	check("in sync", "main", "origin/main", 0, 0)

	commit(dir, "two")
	commit(dir, "three")
	check("ahead", "main", "origin/main", 2, 0)

	// Behind and ahead at once: push from a second clone, then fetch.
	other := t.TempDir()
	git(other, "clone", bare, ".")
	commit(other, "remote-1")
	commit(other, "remote-2")
	commit(other, "remote-3")
	git(other, "push", "origin", "HEAD:main")
	git(dir, "fetch", "origin")
	check("ahead and behind", "main", "origin/main", 2, 3)

	// Branch tracking a local branch.
	git(dir, "checkout", "-b", "topic", "main")
	git(dir, "branch", "--set-upstream-to=main")
	commit(dir, "topic-1")
	check("local upstream", "topic", "main", 1, 0)

	// A tag with the same name must not change the reported branch name.
	git(dir, "tag", "topic")
	compareSteps = false
	check("branch named like a tag", "topic", "main", 1, 0)
	compareSteps = true

	// Upstream that was deleted on the remote counts as no upstream.
	git(dir, "checkout", "-b", "gone-branch", "main")
	git(dir, "push", "-u", "origin", "gone-branch")
	git(other, "push", "origin", "--delete", "gone-branch")
	git(dir, "fetch", "--prune", "origin")
	check("gone upstream", "gone-branch", "", 0, 0)

	// Detached HEAD has no branch checked out; the general lookup answers.
	git(dir, "checkout", "--detach")
	b, u, a, bh, err = r.BranchAheadBehind(ctx, dir)
	if err != nil || b != "HEAD" || u != "" || a != 0 || bh != 0 {
		t.Errorf("detached: got (%q, %q, %d, %d, %v), want (HEAD, \"\", 0, 0, nil)", b, u, a, bh, err)
	}
}
