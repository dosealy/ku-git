package gitcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestPushSubmodulesOnDemand builds a real superproject/submodule fixture
// against bare local remotes and exercises the on-demand push behaviour
// end to end: an unpushed submodule commit is auto-pushed, an
// already-pushed one is skipped via the local fast path, an unchanged
// gitlink triggers nothing, and a detached-HEAD commit contained in no
// local branch surfaces a clear error instead of being pushed.
func TestPushSubmodulesOnDemand(t *testing.T) {
	base := t.TempDir()
	r := NewRunner("")
	ctx := context.Background()

	writeFile := func(path, content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
		)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}

	// 先给子模块远端播种一个初始提交（空仓库无法被 submodule add 引用）。
	subOrigin := filepath.Join(base, "sub-origin")
	seed := filepath.Join(base, "sub")
	git(base, "init", "--bare", "-b", "main", "sub-origin")
	git(base, "clone", subOrigin, "sub")
	writeFile(filepath.Join(seed, "lib.txt"), "v1\n")
	git(seed, "add", ".")
	git(seed, "commit", "-m", "sub v1")
	git(seed, "push", "origin", "HEAD")

	// 父仓库：远端 + 克隆 + 提交推送，再挂载子模块。
	parentOrigin := filepath.Join(base, "parent-origin")
	parent := filepath.Join(base, "parent")
	git(base, "init", "--bare", "-b", "main", "parent-origin")
	git(base, "clone", parentOrigin, "parent")
	writeFile(filepath.Join(parent, "readme.md"), "# parent\n")
	git(parent, "add", ".")
	git(parent, "commit", "-m", "parent init")
	git(parent, "push", "-u", "origin", "HEAD")
	// CVE-2022-39253 的缓解使本地路径 submodule add 需要显式放行 file 协议。
	git(parent, "-c", "protocol.file.allow=always", "submodule", "add", filepath.ToSlash(subOrigin), "libs/sub")
	git(parent, "commit", "-m", "add submodule")
	git(parent, "push", "-u", "origin", "HEAD")

	parentBranch := git(parent, "symbolic-ref", "--short", "HEAD")
	libsSub := filepath.Join(parent, "libs", "sub")

	// 场景一：子模块有未推送提交 → 自动推送后远端应包含该提交。
	writeFile(filepath.Join(libsSub, "lib.txt"), "v2\n")
	git(libsSub, "add", ".")
	git(libsSub, "commit", "-m", "sub v2 (unpushed)")
	v2Sha := git(libsSub, "rev-parse", "HEAD")
	git(parent, "add", "libs/sub")
	git(parent, "commit", "-m", "bump gitlink to v2")

	if err := r.PushSubmodulesOnDemand(ctx, parent, "HEAD", "origin/"+parentBranch, func(string) {}); err != nil {
		t.Fatalf("on-demand push of unpushed commit: %v", err)
	}
	if _, err := r.Run(ctx, subOrigin, "cat-file", "-e", v2Sha+"^{commit}"); err != nil {
		t.Errorf("bare submodule remote does not contain %s after on-demand push: %v", v2Sha, err)
	}

	// 场景二：已推送的提交 → 命中本地快路径直接跳过。把 origin 改指坏地址，
	// 若实现错误地再次联网推送，这里会得到错误。
	git(libsSub, "remote", "set-url", "origin", filepath.ToSlash(filepath.Join(base, "nonexistent-remote")))
	if err := r.PushSubmodulesOnDemand(ctx, parent, "HEAD", "origin/"+parentBranch, func(string) {}); err != nil {
		t.Errorf("already-pushed commit should be skipped, got: %v", err)
	}

	// 场景三：gitlink 未变更 → 即使子模块还有未推送提交，也不做任何尝试。
	writeFile(filepath.Join(libsSub, "lib.txt"), "v3\n")
	git(libsSub, "add", ".")
	git(libsSub, "commit", "-m", "sub v3 (unpushed, unchanged gitlink)")
	if err := r.PushSubmodulesOnDemand(ctx, parent, "HEAD", "HEAD", func(string) {}); err != nil {
		t.Errorf("unchanged gitlink should trigger nothing, got: %v", err)
	}

	// 场景四：分离头指针下提交、不属于任何本地分支 → 明确报错而不是硬推。
	git(libsSub, "checkout", "--detach")
	writeFile(filepath.Join(libsSub, "lib.txt"), "v4\n")
	git(libsSub, "add", ".")
	git(libsSub, "commit", "-m", "detached work")
	detachedSha := git(libsSub, "rev-parse", "HEAD")
	git(parent, "add", "libs/sub")
	git(parent, "commit", "-m", "bump gitlink to detached commit")

	err := r.PushSubmodulesOnDemand(ctx, parent, "HEAD", "HEAD~1", func(string) {})
	if err == nil {
		t.Error("detached commit contained in no local branch should fail, got nil")
	} else if !strings.Contains(err.Error(), "git.submodule.push_detached") || !strings.Contains(err.Error(), detachedSha[:7]) {
		t.Errorf("error should carry the push_detached code and name the commit, got: %v", err)
	}
}
