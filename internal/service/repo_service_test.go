package service

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"kugit/internal/gitcli"
	"kugit/internal/gitmodel"
)

// initTestRepo creates a temp git repo with one committed file and one
// unstaged modification, exercising the real git binary end-to-end.
func initTestRepo(t *testing.T) string {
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
	run("config", "user.email", "test@example.com")
	run("config", "user.name", "test")

	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("line1\nline2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "file.txt")
	run("commit", "-m", "initial commit")

	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("line1\nline2 changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "untracked.txt"), []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}

	return dir
}

func TestRepoServiceOpenAndStatus(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	info, err := svc.OpenRepository(dir)
	if err != nil {
		t.Fatalf("OpenRepository() error = %v", err)
	}
	if info.Path == "" {
		t.Fatal("OpenRepository() returned empty path")
	}

	status, err := svc.Status(info.Path)
	if err != nil {
		t.Fatalf("Status() error = %v", err)
	}
	if status.Branch != "main" {
		t.Errorf("Branch = %q, want %q", status.Branch, "main")
	}
	if len(status.Entries) != 2 {
		t.Fatalf("len(Entries) = %d, want 2 (modified + untracked): %+v", len(status.Entries), status.Entries)
	}

	var sawModified, sawUntracked bool
	for _, e := range status.Entries {
		switch e.Path {
		case "file.txt":
			sawModified = e.Unstaged
		case "untracked.txt":
			sawUntracked = e.Untracked
		}
	}
	if !sawModified {
		t.Error("expected file.txt to show as unstaged-modified")
	}
	if !sawUntracked {
		t.Error("expected untracked.txt to show as untracked")
	}
}

func TestRepoServiceDiffFile(t *testing.T) {
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	diff, err := svc.DiffFile(dir, "file.txt", false)
	if err != nil {
		t.Fatalf("DiffFile() error = %v", err)
	}
	if len(diff.Hunks) != 1 {
		t.Fatalf("len(Hunks) = %d, want 1", len(diff.Hunks))
	}

	var sawAdd, sawDel bool
	for _, l := range diff.Hunks[0].Lines {
		if l.Content == "line2 changed" {
			sawAdd = true
		}
		if l.Content == "line2" {
			sawDel = true
		}
	}
	if !sawAdd || !sawDel {
		t.Errorf("expected diff to show line2 -> line2 changed, got hunks: %+v", diff.Hunks)
	}
}

func TestRepoServiceAddRepoToListNonGit(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := t.TempDir()
	svc := NewRepoService(gitcli.NewRunner(""))

	// 非 git 目录不是 error，而是 NotGit=true + Dir 的结构化结果。
	outcome, err := svc.AddRepoToList(dir, "")
	if err != nil {
		t.Fatalf("AddRepoToList(non-git dir) error = %v, want structured outcome", err)
	}
	if !outcome.NotGit || outcome.Dir != dir {
		t.Fatalf("outcome = %+v, want NotGit=true Dir=%q", outcome, dir)
	}

	summary, err := svc.InitRepository(dir, "")
	if err != nil {
		t.Fatalf("InitRepository() error = %v", err)
	}
	if summary == nil || summary.Path == "" {
		t.Fatalf("InitRepository() summary = %+v, want non-empty path", summary)
	}
	if summary.Branch == "" {
		t.Errorf("empty repo should still report unborn HEAD branch name, got %+v", summary)
	}
}

func TestRepoServiceOpenNonRepo(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	svc := NewRepoService(gitcli.NewRunner(""))
	if _, err := svc.OpenRepository(t.TempDir()); err == nil {
		t.Error("OpenRepository() error = nil, want error for non-repo directory")
	}
}

func TestRepoServiceGroupsAndRepoList(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	group, err := svc.AddGroup("工作项目")
	if err != nil {
		t.Fatalf("AddGroup() error = %v", err)
	}
	if group.Name != "工作项目" {
		t.Errorf("group.Name = %q, want %q", group.Name, "工作项目")
	}

	outcome, err := svc.AddRepoToList(dir, group.ID)
	if err != nil {
		t.Fatalf("AddRepoToList() error = %v", err)
	}
	if outcome.Repo == nil {
		t.Fatal("AddRepoToList() outcome.Repo = nil, want summary")
	}
	summary := outcome.Repo
	if summary.GroupID != group.ID {
		t.Errorf("summary.GroupID = %q, want %q", summary.GroupID, group.ID)
	}
	if summary.Branch != "main" {
		t.Errorf("summary.Branch = %q, want %q", summary.Branch, "main")
	}
	if summary.Upstream != "" {
		t.Errorf("summary.Upstream = %q, want empty (no remote configured)", summary.Upstream)
	}

	repos := svc.ListRepos()
	if len(repos) != 1 || repos[0].Path != summary.Path {
		t.Fatalf("ListRepos() = %+v, want one entry matching %q", repos, summary.Path)
	}

	// Re-adding the same path should update in place, not duplicate.
	if _, err := svc.AddRepoToList(dir, ""); err != nil {
		t.Fatalf("AddRepoToList() (re-add) error = %v", err)
	}
	if repos := svc.ListRepos(); len(repos) != 1 {
		t.Fatalf("ListRepos() after re-add = %d entries, want 1", len(repos))
	}

	if err := svc.MoveRepoToGroup(summary.Path, ""); err != nil {
		t.Fatalf("MoveRepoToGroup() error = %v", err)
	}
	if repos := svc.ListRepos(); repos[0].GroupID != "" {
		t.Errorf("GroupID after move = %q, want empty", repos[0].GroupID)
	}

	if err := svc.RemoveRepoFromList(summary.Path); err != nil {
		t.Fatalf("RemoveRepoFromList() error = %v", err)
	}
	if repos := svc.ListRepos(); len(repos) != 0 {
		t.Errorf("ListRepos() after remove = %d entries, want 0", len(repos))
	}
}

func TestRepoServiceListReposHandlesDeletedPath(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := t.TempDir() // deleted immediately below, so summarize() must hit an error path, not panic
	svc := NewRepoService(gitcli.NewRunner(""))
	svc.state.AddRepo(dir, "gone", "")
	os.RemoveAll(dir)

	repos := svc.ListRepos()
	if len(repos) != 1 {
		t.Fatalf("ListRepos() = %d entries, want 1", len(repos))
	}
	if repos[0].Error == "" {
		t.Error("expected Error to be set for a repo whose directory no longer exists")
	}
}

func TestRepoServiceTrackingBranch(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())

	// Set up a bare "remote" repo and a local clone tracking nothing yet.
	remoteDir := t.TempDir()
	cmd := exec.Command("git", "init", "--bare", "-b", "main")
	cmd.Dir = remoteDir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	localDir := initTestRepo(t)
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = localDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".") // discard the uncommitted changes from initTestRepo
	run("clean", "-fd")
	run("remote", "add", "origin", remoteDir)
	run("push", "origin", "main")

	svc := NewRepoService(gitcli.NewRunner(""))
	if _, err := svc.AddRepoToList(localDir, ""); err != nil {
		t.Fatalf("AddRepoToList() error = %v", err)
	}

	branches, err := svc.ListRemoteTrackingBranches(localDir)
	if err != nil {
		t.Fatalf("ListRemoteTrackingBranches() error = %v", err)
	}
	if len(branches) != 1 || branches[0] != "origin/main" {
		t.Fatalf("ListRemoteTrackingBranches() = %v, want [origin/main]", branches)
	}

	summary, err := svc.SetTrackingBranch(localDir, "origin/main")
	if err != nil {
		t.Fatalf("SetTrackingBranch() error = %v", err)
	}
	if summary.Upstream != "origin/main" {
		t.Errorf("Upstream = %q, want %q", summary.Upstream, "origin/main")
	}
	if summary.Ahead != 0 || summary.Behind != 0 {
		t.Errorf("Ahead/Behind = %d/%d, want 0/0 just after push", summary.Ahead, summary.Behind)
	}
}

func TestRepoServiceListBranchesAndCheckout(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := initTestRepo(t)

	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".") // discard initTestRepo's uncommitted changes so checkout below is clean
	run("clean", "-fd")
	run("branch", "develop")

	svc := NewRepoService(gitcli.NewRunner(""))

	branches, err := svc.ListBranches(dir)
	if err != nil {
		t.Fatalf("ListBranches() error = %v", err)
	}
	if len(branches.Local) != 2 {
		t.Fatalf("len(Local) = %d, want 2: %+v", len(branches.Local), branches.Local)
	}
	var sawMainHead, sawDevelop bool
	for _, b := range branches.Local {
		if b.Name == "main" && b.IsHead {
			sawMainHead = true
		}
		if b.Name == "develop" && !b.IsHead {
			sawDevelop = true
		}
	}
	if !sawMainHead {
		t.Error("expected main to be the current HEAD")
	}
	if !sawDevelop {
		t.Error("expected develop to be listed and not HEAD")
	}

	summary, err := svc.Checkout(dir, "develop")
	if err != nil {
		t.Fatalf("Checkout() error = %v", err)
	}
	if summary.Branch != "develop" {
		t.Errorf("Branch after checkout = %q, want %q", summary.Branch, "develop")
	}

	branches, err = svc.ListBranches(dir)
	if err != nil {
		t.Fatalf("ListBranches() after checkout error = %v", err)
	}
	for _, b := range branches.Local {
		if b.Name == "develop" && !b.IsHead {
			t.Error("expected develop to be HEAD after checkout")
		}
		if b.Name == "main" && b.IsHead {
			t.Error("expected main to no longer be HEAD after checkout")
		}
	}
}

func TestRepoServiceCheckoutConflict(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := initTestRepo(t)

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
	// Discard initTestRepo's uncommitted state, then diverge file.txt between
	// two branches so a later uncommitted edit on main can't be trivially
	// carried across the checkout.
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("checkout", "-b", "develop")
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("develop content\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("commit", "-am", "change on develop")
	run("checkout", "main")

	// Uncommitted edit on main that conflicts with develop's committed version.
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("uncommitted main content\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := NewRepoService(gitcli.NewRunner(""))
	_, err := svc.Checkout(dir, "develop")
	if err == nil {
		t.Fatal("Checkout() error = nil, want error (uncommitted change conflicting with develop's version should block checkout)")
	}
	gitErr, ok := err.(*gitcli.GitError)
	if !ok {
		t.Fatalf("Checkout() error type = %T, want *gitcli.GitError", err)
	}
	if gitErr.Category != gitcli.ErrorCheckoutConflict {
		t.Errorf("Category = %q, want %q (stderr: %q)", gitErr.Category, gitcli.ErrorCheckoutConflict, gitErr.Stderr)
	}
}

func TestRepoServiceStageUnstageCommit(t *testing.T) {
	dir := initTestRepo(t) // file.txt modified (unstaged), untracked.txt untracked
	svc := NewRepoService(gitcli.NewRunner(""))

	if err := svc.Stage(dir, []string{"file.txt"}); err != nil {
		t.Fatalf("Stage() error = %v", err)
	}
	status, err := svc.Status(dir)
	if err != nil {
		t.Fatalf("Status() error = %v", err)
	}
	var fileEntry *gitmodel.StatusEntry
	for i := range status.Entries {
		if status.Entries[i].Path == "file.txt" {
			fileEntry = &status.Entries[i]
		}
	}
	if fileEntry == nil || !fileEntry.Staged || fileEntry.Unstaged {
		t.Fatalf("file.txt after Stage() = %+v, want Staged=true Unstaged=false", fileEntry)
	}

	if err := svc.Unstage(dir, []string{"file.txt"}); err != nil {
		t.Fatalf("Unstage() error = %v", err)
	}
	status, err = svc.Status(dir)
	if err != nil {
		t.Fatalf("Status() error = %v", err)
	}
	for i := range status.Entries {
		if status.Entries[i].Path == "file.txt" && status.Entries[i].Staged {
			t.Errorf("file.txt still staged after Unstage(): %+v", status.Entries[i])
		}
	}

	// Stage everything (paths == nil) and commit.
	if err := svc.Stage(dir, nil); err != nil {
		t.Fatalf("Stage(nil) error = %v", err)
	}
	sha, err := svc.Commit(dir, "test commit")
	if err != nil {
		t.Fatalf("Commit() error = %v", err)
	}
	if len(sha) != 40 {
		t.Errorf("Commit() sha = %q, want a 40-char hex SHA", sha)
	}

	status, err = svc.Status(dir)
	if err != nil {
		t.Fatalf("Status() error = %v", err)
	}
	if len(status.Entries) != 0 {
		t.Errorf("Entries after commit = %+v, want empty (clean working tree)", status.Entries)
	}
}

func TestRepoServiceDiscardChangesAndCleanUntracked(t *testing.T) {
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	if err := svc.DiscardChanges(dir, []string{"file.txt"}); err != nil {
		t.Fatalf("DiscardChanges() error = %v", err)
	}
	content, err := os.ReadFile(filepath.Join(dir, "file.txt"))
	if err != nil {
		t.Fatal(err)
	}
	// Normalize line endings before comparing: on Windows, git's core.autocrlf
	// may rewrite the restored LF content to CRLF, which is expected git
	// behavior, not a DiscardChanges bug.
	normalized := strings.ReplaceAll(string(content), "\r\n", "\n")
	if normalized != "line1\nline2\n" {
		t.Errorf("file.txt content after DiscardChanges() = %q, want original committed content", content)
	}

	if err := svc.CleanUntracked(dir, []string{"untracked.txt"}); err != nil {
		t.Fatalf("CleanUntracked() error = %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "untracked.txt")); !os.IsNotExist(err) {
		t.Errorf("untracked.txt still exists after CleanUntracked(), stat err = %v", err)
	}

	status, err := svc.Status(dir)
	if err != nil {
		t.Fatalf("Status() error = %v", err)
	}
	if len(status.Entries) != 0 {
		t.Errorf("Entries after discard+clean = %+v, want empty", status.Entries)
	}
}

func TestRepoServiceCreateRenameDeleteBranch(t *testing.T) {
	dir := initTestRepo(t)
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".")
	run("clean", "-fd")

	svc := NewRepoService(gitcli.NewRunner(""))

	branches, err := svc.CreateBranch(dir, "feature", "")
	if err != nil {
		t.Fatalf("CreateBranch() error = %v", err)
	}
	if !hasLocalBranch(branches, "feature") {
		t.Fatalf("branches after create = %+v, want to include 'feature'", branches.Local)
	}

	branches, err = svc.RenameBranch(dir, "feature", "feature-renamed")
	if err != nil {
		t.Fatalf("RenameBranch() error = %v", err)
	}
	if hasLocalBranch(branches, "feature") {
		t.Errorf("branches after rename still has 'feature': %+v", branches.Local)
	}
	if !hasLocalBranch(branches, "feature-renamed") {
		t.Fatalf("branches after rename = %+v, want to include 'feature-renamed'", branches.Local)
	}

	branches, err = svc.DeleteBranch(dir, "feature-renamed", false)
	if err != nil {
		t.Fatalf("DeleteBranch() error = %v", err)
	}
	if hasLocalBranch(branches, "feature-renamed") {
		t.Errorf("branches after delete still has 'feature-renamed': %+v", branches.Local)
	}
}

func TestRepoServiceDeleteBranchNotMerged(t *testing.T) {
	dir := initTestRepo(t)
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
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("checkout", "-b", "unmerged-work")
	if err := os.WriteFile(filepath.Join(dir, "extra.txt"), []byte("unmerged content"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "extra.txt")
	run("commit", "-m", "commit only on unmerged-work")
	run("checkout", "main")

	svc := NewRepoService(gitcli.NewRunner(""))

	_, err := svc.DeleteBranch(dir, "unmerged-work", false)
	if err == nil {
		t.Fatal("DeleteBranch(force=false) error = nil, want error for unmerged branch")
	}
	gitErr, ok := err.(*gitcli.GitError)
	if !ok {
		t.Fatalf("DeleteBranch() error type = %T, want *gitcli.GitError", err)
	}
	if gitErr.Category != gitcli.ErrorBranchNotMerged {
		t.Errorf("Category = %q, want %q (stderr: %q)", gitErr.Category, gitcli.ErrorBranchNotMerged, gitErr.Stderr)
	}

	branches, err := svc.DeleteBranch(dir, "unmerged-work", true)
	if err != nil {
		t.Fatalf("DeleteBranch(force=true) error = %v", err)
	}
	if hasLocalBranch(branches, "unmerged-work") {
		t.Errorf("branches after force delete still has 'unmerged-work': %+v", branches.Local)
	}
}

func TestRepoServiceDeleteRemoteBranch(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())

	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	dir := initTestRepo(t)
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("remote", "add", "origin", bareDir)
	run("push", "origin", "HEAD:main", "HEAD:feature")

	hasRemoteRef := func(list *BranchList, name string) bool {
		for _, r := range list.Remote {
			if r == name {
				return true
			}
		}
		return false
	}
	serverHasBranch := func(name string) bool {
		cmd := exec.Command("git", "rev-parse", "--verify", "--quiet", "refs/heads/"+name)
		cmd.Dir = bareDir
		return cmd.Run() == nil
	}

	svc := NewRepoService(gitcli.NewRunner(""))

	// Local-only delete: tracking ref gone, branch still on the server.
	branches, err := svc.DeleteRemoteBranch(dir, "origin", "feature", false)
	if err != nil {
		t.Fatalf("DeleteRemoteBranch(fromServer=false) error = %v", err)
	}
	if hasRemoteRef(branches, "origin/feature") {
		t.Errorf("remote list after local delete still has 'origin/feature': %+v", branches.Remote)
	}
	if !serverHasBranch("feature") {
		t.Error("branch 'feature' deleted on server by a local-only delete")
	}

	// Fetch restores the tracking ref since the branch still exists remotely.
	if err := svc.Fetch(dir); err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}
	if branches, err = svc.ListBranches(dir); err != nil {
		t.Fatalf("ListBranches() error = %v", err)
	} else if !hasRemoteRef(branches, "origin/feature") {
		t.Errorf("Fetch() did not restore 'origin/feature': %+v", branches.Remote)
	}

	// Server delete: branch gone locally and on the server.
	branches, err = svc.DeleteRemoteBranch(dir, "origin", "feature", true)
	if err != nil {
		t.Fatalf("DeleteRemoteBranch(fromServer=true) error = %v", err)
	}
	if hasRemoteRef(branches, "origin/feature") {
		t.Errorf("remote list after server delete still has 'origin/feature': %+v", branches.Remote)
	}
	if serverHasBranch("feature") {
		t.Error("branch 'feature' still exists on server after DeleteRemoteBranch(fromServer=true)")
	}
}

func TestRepoServiceRemoteTags(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())

	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	dir := initTestRepo(t)
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("remote", "add", "origin", bareDir)
	run("push", "origin", "HEAD:main")
	run("tag", "v1")
	run("push", "origin", "refs/tags/v1")
	run("tag", "local-only")

	serverHasTag := func(name string) bool {
		cmd := exec.Command("git", "rev-parse", "--verify", "--quiet", "refs/tags/"+name)
		cmd.Dir = bareDir
		return cmd.Run() == nil
	}
	hasTag := func(tags []TagInfo, name string) bool {
		for _, tg := range tags {
			if tg.Name == name {
				return true
			}
		}
		return false
	}

	svc := NewRepoService(gitcli.NewRunner(""))

	// Server delete: gone on the server, local copy untouched.
	if err := svc.DeleteRemoteTag(dir, "origin", "v1"); err != nil {
		t.Fatalf("DeleteRemoteTag() error = %v", err)
	}
	if serverHasTag("v1") {
		t.Error("tag 'v1' still on server after DeleteRemoteTag")
	}
	tags, err := svc.ListTags(dir)
	if err != nil {
		t.Fatalf("ListTags() error = %v", err)
	}
	if !hasTag(tags, "v1") {
		t.Error("DeleteRemoteTag removed the local tag 'v1'")
	}

	// A tag created on the server by someone else (on a commit the plain fetch
	// would not pull in) arrives through FetchTags; local-only tags survive.
	other := t.TempDir()
	clone := exec.Command("git", "clone", bareDir, other)
	if out, err := clone.CombinedOutput(); err != nil {
		t.Fatalf("git clone failed: %v\n%s", err, out)
	}
	for _, args := range [][]string{
		{"-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "side"},
		{"tag", "from-server"},
		{"push", "origin", "refs/tags/from-server"},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = other
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	res, err := svc.FetchTags(dir, false)
	if err != nil {
		t.Fatalf("FetchTags() error = %v", err)
	}
	if !hasTag(res.Tags, "from-server") {
		t.Errorf("FetchTags() did not bring 'from-server': %+v", res.Tags)
	}
	if !hasTag(res.Tags, "local-only") {
		t.Errorf("FetchTags() dropped the local-only tag: %+v", res.Tags)
	}
	if res.Rejected == nil || len(res.Rejected) != 0 {
		t.Errorf("FetchTags() Rejected = %#v, want empty non-nil", res.Rejected)
	}

	// A tag with the same name but a different target on the remote is not
	// overwritten: it is reported in Rejected, the other new tags still arrive,
	// and the local tag stays where it was until a forced fetch.
	revParse := func(d, ref string) string {
		t.Helper()
		cmd := exec.Command("git", "rev-parse", ref)
		cmd.Dir = d
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git rev-parse %s failed: %v\n%s", ref, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	runIn := func(d string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = d
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("tag", "moved") // local HEAD
	localMoved := revParse(dir, "refs/tags/moved^{commit}")
	runIn(other, "tag", "moved") // other's HEAD ("side"), a different commit
	runIn(other, "tag", "fresh")
	runIn(other, "push", "origin", "refs/tags/moved", "refs/tags/fresh")
	remoteMoved := revParse(other, "refs/tags/moved^{commit}")
	if localMoved == remoteMoved {
		t.Fatal("test setup: local and remote 'moved' tags must differ")
	}

	res, err = svc.FetchTags(dir, false)
	if err != nil {
		t.Fatalf("FetchTags() with a conflicting tag error = %v", err)
	}
	if len(res.Rejected) != 1 || res.Rejected[0] != "moved" {
		t.Errorf("FetchTags() Rejected = %v, want [moved]", res.Rejected)
	}
	if !hasTag(res.Tags, "fresh") {
		t.Errorf("FetchTags() skipped the non-conflicting tag 'fresh': %+v", res.Tags)
	}
	if got := revParse(dir, "refs/tags/moved^{commit}"); got != localMoved {
		t.Errorf("unforced FetchTags() moved local tag 'moved' to %s", got)
	}

	res, err = svc.FetchTags(dir, true)
	if err != nil {
		t.Fatalf("FetchTags(force) error = %v", err)
	}
	if len(res.Rejected) != 0 {
		t.Errorf("FetchTags(force) Rejected = %v, want none", res.Rejected)
	}
	if got := revParse(dir, "refs/tags/moved^{commit}"); got != remoteMoved {
		t.Errorf("FetchTags(force) local 'moved' = %s, want remote %s", got, remoteMoved)
	}
	if !hasTag(res.Tags, "local-only") {
		t.Errorf("FetchTags(force) dropped the local-only tag: %+v", res.Tags)
	}
}

func TestDetectRepoStateMerging(t *testing.T) {
	dir := initTestRepo(t)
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
	run("checkout", "--", ".")
	run("clean", "-fd")

	if got := gitcli.DetectRepoState(dir); got != gitcli.RepoStateNormal {
		t.Errorf("DetectRepoState() before merge = %q, want %q", got, gitcli.RepoStateNormal)
	}

	// Create a merge conflict: diverge file.txt on two branches, then merge.
	run("checkout", "-b", "branch-a")
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("branch-a content\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("commit", "-am", "change on branch-a")
	run("checkout", "main")
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("main content\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("commit", "-am", "change on main")

	mergeCmd := exec.Command("git", "merge", "branch-a")
	mergeCmd.Dir = dir
	_ = mergeCmd.Run() // expected to fail with a conflict — that's the point

	if got := gitcli.DetectRepoState(dir); got != gitcli.RepoStateMerging {
		t.Errorf("DetectRepoState() during conflicted merge = %q, want %q", got, gitcli.RepoStateMerging)
	}
}

func hasLocalBranch(list *BranchList, name string) bool {
	for _, b := range list.Local {
		if b.Name == name {
			return true
		}
	}
	return false
}

func TestRepoServiceRemoteManagement(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	remotes, err := svc.ListRemotes(dir)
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

	remotes, err = svc.AddRemote(dir, "origin", bareDir)
	if err != nil {
		t.Fatalf("AddRemote() error = %v", err)
	}
	if len(remotes) != 1 || remotes[0].Name != "origin" {
		t.Fatalf("AddRemote() result = %+v, want one 'origin' entry", remotes)
	}

	remotes, err = svc.RemoveRemote(dir, "origin")
	if err != nil {
		t.Fatalf("RemoveRemote() error = %v", err)
	}
	if len(remotes) != 0 {
		t.Errorf("ListRemotes() after remove = %+v, want empty", remotes)
	}
}

// Push/Pull/Fetch must not panic when s.ctx is nil (Startup not called, as
// in these tests) — emitProgress should just skip emitting the Wails event.
func TestRepoServicePushPullFetchWithoutWailsContext(t *testing.T) {
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())

	bareDir := t.TempDir()
	bareCmd := exec.Command("git", "init", "--bare", "-b", "main")
	bareCmd.Dir = bareDir
	if out, err := bareCmd.CombinedOutput(); err != nil {
		t.Fatalf("git init --bare failed: %v\n%s", err, out)
	}

	dir := initTestRepo(t)
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("remote", "add", "origin", bareDir)

	svc := NewRepoService(gitcli.NewRunner(""))
	if err := svc.Push(dir); err != nil {
		// First push has no upstream configured yet — fall back to an
		// explicit push so Pull/Fetch below have something to work with.
		run("push", "-u", "origin", "main")
	}
	if err := svc.Fetch(dir); err != nil {
		t.Fatalf("Fetch() error = %v", err)
	}
	if err := svc.Pull(dir); err != nil {
		t.Fatalf("Pull() error = %v", err)
	}
}

func TestRepoServiceLogTopologyAndCommitsBySHA(t *testing.T) {
	dir := initTestRepo(t)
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
	run("checkout", "--", ".")
	run("clean", "-fd")
	run("checkout", "-b", "feature")
	if err := os.WriteFile(filepath.Join(dir, "feature.txt"), []byte("feature\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "feature.txt")
	run("commit", "-m", "feature commit")
	run("checkout", "main")
	run("merge", "--no-ff", "-m", "merge feature", "feature")

	svc := NewRepoService(gitcli.NewRunner(""))

	rows, err := svc.LogTopology(dir, 0)
	if err != nil {
		t.Fatalf("LogTopology() error = %v", err)
	}
	if len(rows) != 3 {
		t.Fatalf("len(rows) = %d, want 3 (root, feature commit, merge)", len(rows))
	}
	// The merge commit (row 0, newest) should be a 2-parent merge in lane 0,
	// with an edge fanning out to the feature branch's lane.
	if len(rows[0].Edges) != 2 {
		t.Errorf("merge commit Edges = %+v, want 2 (mainline + feature branch)", rows[0].Edges)
	}

	shas := make([]string, len(rows))
	for i, r := range rows {
		shas[i] = r.SHA
	}
	commits, err := svc.CommitsBySHA(dir, shas)
	if err != nil {
		t.Fatalf("CommitsBySHA() error = %v", err)
	}
	if len(commits) != len(rows) {
		t.Fatalf("len(commits) = %d, want %d (same length as rows, same order)", len(commits), len(rows))
	}
	for i, row := range rows {
		if row.SHA != commits[i].SHA {
			t.Errorf("rows[%d].SHA = %q != commits[%d].SHA = %q — CommitsBySHA must preserve requested order", i, row.SHA, i, commits[i].SHA)
		}
	}

	mergeSHA := rows[0].SHA
	detail, err := svc.CommitDetail(dir, mergeSHA)
	if err != nil {
		t.Fatalf("CommitDetail() error = %v", err)
	}
	if detail.Commit.Subject != "merge feature" {
		t.Errorf("detail.Commit.Subject = %q, want %q", detail.Commit.Subject, "merge feature")
	}
	var sawFeatureTxt bool
	for _, f := range detail.Files {
		if f.Path == "feature.txt" {
			sawFeatureTxt = true
		}
	}
	if !sawFeatureTxt {
		t.Errorf("detail.Files = %+v, want to include feature.txt", detail.Files)
	}
}

func TestRepoServiceLogTopologyMaxCount(t *testing.T) {
	dir := initTestRepo(t)
	svc := NewRepoService(gitcli.NewRunner(""))

	rows, err := svc.LogTopology(dir, 1)
	if err != nil {
		t.Fatalf("LogTopology() error = %v", err)
	}
	if len(rows) != 1 {
		t.Errorf("len(rows) = %d, want 1 (maxCount honored)", len(rows))
	}
}

// pollTestService builds a RepoService whose status poller runs fast and
// whose emissions land in the bounded queue without ever touching the
// Wails runtime: s.ctx is a plain Background, so emitAsync enqueues, but
// the dispatcher goroutine that would call EventsEmit only starts in
// Startup, which these tests never invoke.
func pollTestService(t *testing.T) *RepoService {
	t.Helper()
	t.Setenv("KUGIT_CONFIG_DIR", t.TempDir())
	svc := NewRepoService(gitcli.NewRunner(""))
	svc.ctx = context.Background()
	svc.statusPollInterval = 30 * time.Millisecond
	return svc
}

// drainPollEvents empties the emit queue and reports whether any
// repo:changed job was pending.
func drainPollEvents(svc *RepoService) (sawChange bool) {
	for {
		select {
		case job := <-svc.emitQueue:
			if job.name == "repo:changed" {
				sawChange = true
			}
		default:
			return sawChange
		}
	}
}

// waitRepoChanged blocks until a repo:changed job arrives or timeout
// elapses. Non-matching jobs (none exist in these tests) are skipped.
func waitRepoChanged(svc *RepoService, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		select {
		case job := <-svc.emitQueue:
			if job.name == "repo:changed" {
				return true
			}
		case <-time.After(20 * time.Millisecond):
		}
	}
	return false
}

func TestStatusPollEmitsOnExternalEdit(t *testing.T) {
	dir := initTestRepo(t)
	svc := pollTestService(t)
	stop := svc.startStatusPoll(dir)
	defer stop()

	// Let the baseline probe land (first tick after the interval).
	time.Sleep(10 * svc.statusPollInterval)
	if saw := drainPollEvents(svc); saw {
		t.Fatal("baseline probe must not emit repo:changed")
	}

	// Simulate an external editor: modify a tracked file on disk. This
	// never touches .git, so only the poller — not fsnotify — can see it.
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("externally rewritten\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !waitRepoChanged(svc, 2*time.Second) {
		t.Fatal("no repo:changed emitted after an external edit")
	}
}

func TestStatusPollSwallowsEchoOfUserOp(t *testing.T) {
	dir := initTestRepo(t)
	svc := pollTestService(t)
	stop := svc.startStatusPoll(dir)
	defer stop()

	time.Sleep(10 * svc.statusPollInterval)
	if saw := drainPollEvents(svc); saw {
		t.Fatal("baseline probe must not emit repo:changed")
	}

	// A user-initiated command just completed on this repo...
	svc.userOpMu.Lock()
	svc.userOpDir = dir
	svc.userOpDoneAt = time.Now()
	svc.userOpMu.Unlock()

	// ...and changed the fingerprint, as a stage/commit would.
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("changed by our op\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Silence is expected for the whole echo window...
	window := svc.statusPollInterval + userOpEchoMargin
	deadline := time.Now().Add(window + 200*time.Millisecond)
	for time.Now().Before(deadline) {
		select {
		case job := <-svc.emitQueue:
			t.Fatalf("echo emitted %q during suppression window", job.name)
		case <-time.After(20 * time.Millisecond):
		}
	}
	// ...and the change must have been absorbed into the baseline, so no
	// late emission either.
	if saw := drainPollEvents(svc); saw {
		t.Fatal("echo leaked after the suppression window")
	}
	if waitRepoChanged(svc, 300*time.Millisecond) {
		t.Fatal("echo emitted late — baseline was not absorbed")
	}
}
