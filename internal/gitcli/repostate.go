package gitcli

import (
	"os"
	"path/filepath"
)

// RepoState reports whether a repo is mid-merge/rebase/cherry-pick, so the
// UI can explain otherwise-confusing operation failures (e.g. checkout or
// commit refusing to proceed) instead of leaving the user guessing.
type RepoState string

const (
	RepoStateNormal        RepoState = "normal"
	RepoStateMerging       RepoState = "merging"
	RepoStateRebasing      RepoState = "rebasing"
	RepoStateCherryPicking RepoState = "cherry_picking"
)

// DetectRepoState inspects repoPath's .git control files. It only touches
// the filesystem (no git subprocess), so it's cheap to call alongside every
// status/summary refresh.
func DetectRepoState(repoPath string) RepoState {
	gitDir := filepath.Join(repoPath, ".git")
	if fileExists(filepath.Join(gitDir, "MERGE_HEAD")) {
		return RepoStateMerging
	}
	if dirExists(filepath.Join(gitDir, "rebase-merge")) || dirExists(filepath.Join(gitDir, "rebase-apply")) {
		return RepoStateRebasing
	}
	if fileExists(filepath.Join(gitDir, "CHERRY_PICK_HEAD")) {
		return RepoStateCherryPicking
	}
	return RepoStateNormal
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}
