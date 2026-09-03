package gitcli

import (
	"context"
	"os"
	"os/exec"
	"testing"
)

func initRemoteTestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command("git", "init", "-b", "main")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init failed: %v\n%s", err, out)
	}
	return dir
}

func TestListAddRemoveRemote(t *testing.T) {
	dir := initRemoteTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	remotes, err := r.ListRemotes(ctx, dir)
	if err != nil {
		t.Fatalf("ListRemotes() error = %v", err)
	}
	if len(remotes) != 0 {
		t.Fatalf("ListRemotes() on fresh repo = %+v, want empty", remotes)
	}

	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	if err := r.AddRemote(ctx, dir, "origin", bareDir); err != nil {
		t.Fatalf("AddRemote() error = %v", err)
	}

	remotes, err = r.ListRemotes(ctx, dir)
	if err != nil {
		t.Fatalf("ListRemotes() error = %v", err)
	}
	if len(remotes) != 1 {
		t.Fatalf("ListRemotes() after add = %+v, want 1 entry", remotes)
	}
	if remotes[0].Name != "origin" {
		t.Errorf("remote.Name = %q, want %q", remotes[0].Name, "origin")
	}
	if remotes[0].FetchURL == "" || remotes[0].PushURL == "" {
		t.Errorf("remote = %+v, want both FetchURL and PushURL set", remotes[0])
	}

	if err := r.RemoveRemote(ctx, dir, "origin"); err != nil {
		t.Fatalf("RemoveRemote() error = %v", err)
	}
	remotes, err = r.ListRemotes(ctx, dir)
	if err != nil {
		t.Fatalf("ListRemotes() error = %v", err)
	}
	if len(remotes) != 0 {
		t.Errorf("ListRemotes() after remove = %+v, want empty", remotes)
	}
}

func TestFetchPullPushAgainstRealRemote(t *testing.T) {
	// End-to-end: local repo pushes to a bare "remote", a second clone
	// fetches/pulls it, exercising the real subprocess + progress-streaming
	// path (RunWithProgress), not just the porcelain output.
	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	run := func(dir string, args ...string) {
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

	dirA := t.TempDir()
	run(dirA, "init", "-b", "main")
	run(dirA, "config", "user.email", "a@example.com")
	run(dirA, "config", "user.name", "a")
	if err := os.WriteFile(dirA+"/file.txt", []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(dirA, "add", "file.txt")
	run(dirA, "commit", "-m", "init")
	run(dirA, "remote", "add", "origin", bareDir)
	run(dirA, "push", "-u", "origin", "main")

	r := NewRunner("")
	ctx := context.Background()

	dirB := t.TempDir()
	run(dirB, "clone", bareDir, ".")
	run(dirB, "config", "user.email", "b@example.com")
	run(dirB, "config", "user.name", "b")

	// dirA makes a new commit and pushes it via our streaming Push().
	if err := os.WriteFile(dirA+"/file2.txt", []byte("more\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run(dirA, "add", "file2.txt")
	run(dirA, "commit", "-m", "second commit")

	var pushLines []string
	if err := r.Push(ctx, dirA, func(line string) { pushLines = append(pushLines, line) }); err != nil {
		t.Fatalf("Push() error = %v", err)
	}

	// dirB fetches, shouldn't have file2.txt locally yet until it pulls.
	var fetchLines []string
	if err := r.Fetch(ctx, dirB, func(line string) { fetchLines = append(fetchLines, line) }); err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}

	var pullLines []string
	if err := r.Pull(ctx, dirB, func(line string) { pullLines = append(pullLines, line) }); err != nil {
		t.Fatalf("Pull() error = %v", err)
	}

	if _, err := os.Stat(dirB + "/file2.txt"); err != nil {
		t.Errorf("file2.txt not present in dirB after Pull(): %v", err)
	}

	// We don't assert on exact progress line content (git's wording varies by
	// version/transport), just that the streaming path produced *some* output
	// for at least one of these network operations.
	if len(pushLines)+len(fetchLines)+len(pullLines) == 0 {
		t.Error("expected at least one streamed line across push/fetch/pull, got none")
	}
}
