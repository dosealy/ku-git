package gitcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// gitRun 在 dir 里执行 git，失败即 Fatal（测试环境专用便捷封装）。
func gitRun(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
	return string(out)
}

// initCherryPickTestRepo 返回一个 cherry-pick 冲突仓库：main 与
// branch-a 对 file.txt 各改了一版，在 main 上 pick branch-a 的提交。
func initCherryPickTestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	gitRun(t, dir, "init", "-b", "main")
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("hello\n"), 0o644)
	gitRun(t, dir, "add", "file.txt")
	gitRun(t, dir, "commit", "-m", "init")
	gitRun(t, dir, "checkout", "-b", "branch-a")
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("branch-a content\n"), 0o644)
	gitRun(t, dir, "commit", "-am", "pick me")
	gitRun(t, dir, "checkout", "main")
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("main content\n"), 0o644)
	gitRun(t, dir, "commit", "-am", "change on main")

	cmd := exec.Command("git", "cherry-pick", "branch-a")
	cmd.Dir = dir
	_ = cmd.Run() // 预期冲突失败——这正是要测的状态
	return dir
}

// 核心回归：全部冲突用「我方」解决后，写入内容与 HEAD 完全一致，
// git status 里不再有任何条目（暂存区"看起来是空的"），但 MERGE_HEAD
// 还在——必须能提交一个与 HEAD 同树的合并提交来结束合并。UI 的提交
// 按钮依赖这一事实（否则用户会被卡死在"合并中"只剩 Abort 可点）。
func TestCommitConcludesMergeResolvedWithOurs(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	if err := r.ResolveConflictOurs(ctx, dir, "file.txt"); err != nil {
		t.Fatalf("ResolveConflictOurs() error = %v", err)
	}
	if got := gitRun(t, dir, "status", "--porcelain"); got != "" {
		t.Fatalf("全部用我方解决后 status --porcelain = %q, want 空（我方版本与 HEAD 一致）", got)
	}
	if got := DetectRepoState(dir); got != RepoStateMerging {
		t.Fatalf("解决后 DetectRepoState() = %q, want merging（未提交前合并未结束）", got)
	}

	sha, err := r.Commit(ctx, dir, "Merge branch 'branch-a'")
	if err != nil {
		t.Fatalf("Commit() 结束合并失败: %v（git 必须允许提交与 HEAD 同树的合并提交）", err)
	}
	if sha == "" {
		t.Fatal("Commit() 返回空 sha")
	}
	if got := DetectRepoState(dir); got != RepoStateNormal {
		t.Fatalf("提交后 DetectRepoState() = %q, want normal", got)
	}
	// 合并提交必须有第二个父提交，证明这真的是 merge commit 而非普通提交。
	gitRun(t, dir, "rev-parse", "--verify", "HEAD^2")
}

// MergeCommitMessage：合并进行中返回 git 预备的消息（首行 "Merge
// branch …"），提交结束后返回空。
func TestMergeCommitMessage(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	msg, err := r.MergeCommitMessage(ctx, dir)
	if err != nil {
		t.Fatalf("MergeCommitMessage() error = %v", err)
	}
	if !strings.Contains(msg, "Merge branch 'branch-a'") {
		t.Fatalf("MERGE_MSG = %q, want 包含 \"Merge branch 'branch-a'\"", msg)
	}

	if err := r.ResolveConflictTheirs(ctx, dir, "file.txt"); err != nil {
		t.Fatalf("ResolveConflictTheirs() error = %v", err)
	}
	if _, err := r.Commit(ctx, dir, "Merge branch 'branch-a'"); err != nil {
		t.Fatalf("Commit() error = %v", err)
	}
	msg, err = r.MergeCommitMessage(ctx, dir)
	if err != nil {
		t.Fatalf("MergeCommitMessage() after commit error = %v", err)
	}
	if msg != "" {
		t.Fatalf("提交后 MERGE_MSG = %q, want 空", msg)
	}
}

// cherry-pick 冲突同理：全部解决后一次普通提交即可结束（git 会清掉
// CHERRY_PICK_HEAD），前端把 cherry_picking 也纳入"可提交"状态的依据。
func TestCommitConcludesCherryPick(t *testing.T) {
	dir := initCherryPickTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	if got := DetectRepoState(dir); got != RepoStateCherryPicking {
		t.Fatalf("初始 DetectRepoState() = %q, want cherry_picking", got)
	}
	if err := r.ResolveConflictTheirs(ctx, dir, "file.txt"); err != nil {
		t.Fatalf("ResolveConflictTheirs() error = %v", err)
	}
	if _, err := r.Commit(ctx, dir, "pick me"); err != nil {
		t.Fatalf("Commit() 结束 cherry-pick 失败: %v", err)
	}
	if got := DetectRepoState(dir); got != RepoStateNormal {
		t.Fatalf("提交后 DetectRepoState() = %q, want normal", got)
	}
}
