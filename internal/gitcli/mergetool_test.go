package gitcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// initMergetoolTestRepo 返回一个带未解决冲突的仓库：main 与 branch-a
// 对 file.txt 各改了一版再 merge，index 里留下 stage 1/2/3 三条。
func initMergetoolTestRepo(t *testing.T) string {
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
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("hello\n"), 0o644)
	run("add", "file.txt")
	run("commit", "-m", "init")
	run("checkout", "-b", "branch-a")
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("branch-a content\n"), 0o644)
	run("commit", "-am", "change on branch-a")
	run("checkout", "main")
	os.WriteFile(filepath.Join(dir, "file.txt"), []byte("main content\n"), 0o644)
	run("commit", "-am", "change on main")

	mergeCmd := exec.Command("git", "merge", "branch-a")
	mergeCmd.Dir = dir
	_ = mergeCmd.Run() // 预期冲突失败——这正是要测的状态
	return dir
}

// unresolvedPaths 返回 dir 中 `git ls-files -u` 的输出（非空即仍有
// 未解决冲突条目）。
func unresolvedPaths(t *testing.T, dir string) string {
	t.Helper()
	cmd := exec.Command("git", "ls-files", "-u")
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git ls-files -u failed: %v\n%s", err, out)
	}
	return string(out)
}

// 用户自己配置了 merge.tool（仓库本地）：必须原样使用（不自动探测），
// 且真实跑完 `git mergetool` 的完整闭环——自定义 cmd 写入 $MERGED，
// git 视为已解决并 add，调用返回后 index 里不应再有 stage 1/2/3。
// 工具 cmd 故意写得"秒退"，证明等待-返回语义（--wait）不依赖工具本身。
func TestOpenMergeToolConfiguredTool(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("config", "merge.tool", "faketool")
	run("config", `mergetool.faketool.cmd`, `printf resolved-content >"$MERGED"`)

	if got := unresolvedPaths(t, dir); got == "" {
		t.Fatal("预置的冲突仓库没有未解决条目，测试前置失败")
	}

	msg, err := r.OpenMergeTool(ctx, dir)
	if err != nil {
		t.Fatalf("OpenMergeTool() error = %v", err)
	}
	if !strings.Contains(msg, "faketool") {
		t.Errorf("OpenMergeTool() 消息 = %q, 应包含配置的工具名 faketool", msg)
	}
	if got := unresolvedPaths(t, dir); got != "" {
		t.Errorf("mergetool 成功后仍有未解决条目:\n%s", got)
	}

	// 全部解决后再调一次：mergetool 输出 "No files need merging"，
	// 应返回友好摘要而不是错误。
	msg, err = r.OpenMergeTool(ctx, dir)
	if err != nil {
		t.Fatalf("第二次 OpenMergeTool() error = %v", err)
	}
	if !strings.Contains(msg, "No conflicts to resolve") {
		t.Errorf("第二次 OpenMergeTool() 消息 = %q, 应说明没有待解决冲突", msg)
	}
}

// 探测命中：临时目录放一个假 exe，覆盖候选列表（探测读固定安装路径，
// 机器相关，故注入可控列表），断言返回的 tool/label/路径及正斜杠转换。
func TestDetectMergeToolHit(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("路径探测是 Windows 专属行为")
	}
	fake := filepath.Join(t.TempDir(), "FakeMerge.exe")
	if err := os.WriteFile(fake, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}

	old := mergeToolCandidates
	mergeToolCandidates = []mergeToolCandidate{
		{tool: "fake", label: "FakeMerge", paths: []string{fake}},
	}
	defer func() { mergeToolCandidates = old }()

	label, tool, path, ok := detectMergeTool()
	if !ok || tool != "fake" || label != "FakeMerge" {
		t.Fatalf("detectMergeTool() = (%q, %q, %q, %v), want fake/FakeMerge/true", label, tool, path, ok)
	}
	if path != strings.ReplaceAll(fake, `\`, `/`) {
		t.Errorf("detectMergeTool() path = %q, want 正斜杠形式 %q", path, strings.ReplaceAll(fake, `\`, `/`))
	}
}

// 探测未命中：候选列表为空时应明确返回 ok=false（调用方据此给指引）。
func TestDetectMergeToolMiss(t *testing.T) {
	old := mergeToolCandidates
	mergeToolCandidates = []mergeToolCandidate{}
	defer func() { mergeToolCandidates = old }()

	if _, _, _, ok := detectMergeTool(); ok {
		t.Fatal("空候选列表时 detectMergeTool() 仍返回 ok=true")
	}
}
