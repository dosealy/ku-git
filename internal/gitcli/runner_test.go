package gitcli

import (
	"context"
	"strings"
	"testing"
)

func TestRunnerVersion(t *testing.T) {
	r := NewRunner("")
	version, err := r.Version(context.Background())
	if err != nil {
		t.Fatalf("Version() error = %v (is git installed on PATH?)", err)
	}
	if !strings.HasPrefix(version, "git version") {
		t.Errorf("Version() = %q, want prefix %q", version, "git version")
	}
}

func TestRunnerCheckInstalledMissing(t *testing.T) {
	r := NewRunner("definitely-not-a-real-git-binary")
	if err := r.CheckInstalled(); err == nil {
		t.Error("CheckInstalled() error = nil, want error for missing binary")
	}
}

func TestRunnerRunNonZeroExit(t *testing.T) {
	r := NewRunner("")
	_, err := r.Run(context.Background(), t.TempDir(), "status")
	if err == nil {
		t.Fatal("Run() error = nil, want error when dir is not a git repo")
	}
	gitErr, ok := err.(*GitError)
	if !ok {
		t.Fatalf("Run() error type = %T, want *GitError", err)
	}
	if gitErr.Category != ErrorNotAGitRepo {
		t.Errorf("Category = %q, want %q (stderr: %q)", gitErr.Category, ErrorNotAGitRepo, gitErr.Stderr)
	}
}
