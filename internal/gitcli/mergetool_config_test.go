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

// initConfigTestRepo 建一个干净的空仓库，专供配置读写测试；同时把
// GIT_CONFIG_GLOBAL 指到临时文件——SetMergeToolConfig 写的是 --global
// 层，不隔离会污染真实 ~/.gitconfig。Runner 的 sanitizedEnv 继承
// os.Environ()，t.Setenv 的值能传进每次 git 调用。
func initConfigTestRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(dir, "global.gitconfig"))

	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
	run("init", "-b", "main")
	return dir
}

// 写入 → 读回 → 清除的完整回环；重复清除（键不存在、git 退出码 5）
// 也必须成功——那正是"已清除"的目标状态。
func TestMergeToolConfigRoundtrip(t *testing.T) {
	dir := initConfigTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	info, err := r.GetMergeToolConfig(ctx, dir)
	if err != nil {
		t.Fatalf("GetMergeToolConfig() error = %v", err)
	}
	if info.Tool != "" || info.Path != "" {
		t.Fatalf("初始 GetMergeToolConfig() = (%q, %q), want 均为空", info.Tool, info.Path)
	}

	if err := r.SetMergeToolConfig(ctx, dir, "winmerge", "C:/Tools/WinMerge/WinMergeU.exe"); err != nil {
		t.Fatalf("SetMergeToolConfig(winmerge) error = %v", err)
	}
	info, err = r.GetMergeToolConfig(ctx, dir)
	if err != nil {
		t.Fatalf("配置后 GetMergeToolConfig() error = %v", err)
	}
	if info.Tool != "winmerge" || info.Path != "C:/Tools/WinMerge/WinMergeU.exe" {
		t.Fatalf("配置后 GetMergeToolConfig() = (%q, %q), want winmerge 与写入的路径", info.Tool, info.Path)
	}

	for i := 0; i < 2; i++ {
		if err := r.SetMergeToolConfig(ctx, dir, "", ""); err != nil {
			t.Fatalf("第 %d 次 SetMergeToolConfig(\"\") error = %v", i+1, err)
		}
	}
	info, err = r.GetMergeToolConfig(ctx, dir)
	if err != nil {
		t.Fatalf("清除后 GetMergeToolConfig() error = %v", err)
	}
	if info.Tool != "" {
		t.Fatalf("清除后 GetMergeToolConfig().Tool = %q, want 空", info.Tool)
	}
}

// 非法输入必须整体拒绝且不留半截配置：工具名含空格/特殊字符（它会被
// 拼进 mergetool.<name>.path 配置键）、只有路径没有工具名。
func TestSetMergeToolConfigValidation(t *testing.T) {
	dir := initConfigTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	bad := []struct{ tool, path string }{
		{"bad tool", "x"},
		{"a;rm", "x"},
		{"", "C:/some/path.exe"},
	}
	for _, c := range bad {
		if err := r.SetMergeToolConfig(ctx, dir, c.tool, c.path); err == nil {
			t.Errorf("SetMergeToolConfig(%q, %q) 应返回错误", c.tool, c.path)
		}
	}

	info, err := r.GetMergeToolConfig(ctx, dir)
	if err != nil {
		t.Fatalf("GetMergeToolConfig() error = %v", err)
	}
	if info.Tool != "" {
		t.Errorf("被拒绝的调用不应留下配置，Tool = %q", info.Tool)
	}
}

// 探测列表注入：GetMergeToolConfig 的 Tools 字段应列出本机全部候选
// （不止第一个），路径转正斜杠。
func TestGetMergeToolConfigDetectsInstalled(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("路径探测是 Windows 专属行为")
	}
	dir := initConfigTestRepo(t)

	fakeDir := t.TempDir()
	fakeA := filepath.Join(fakeDir, "FakeMergeA.exe")
	fakeB := filepath.Join(fakeDir, "FakeMergeB.exe")
	for _, f := range []string{fakeA, fakeB} {
		if err := os.WriteFile(f, []byte("x"), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	old := mergeToolCandidates
	mergeToolCandidates = []mergeToolCandidate{
		{tool: "fakea", label: "FakeMergeA", paths: []string{fakeA}},
		{tool: "fakeb", label: "FakeMergeB", paths: []string{fakeB}},
	}
	defer func() { mergeToolCandidates = old }()

	r := NewRunner("")
	info, err := r.GetMergeToolConfig(context.Background(), dir)
	if err != nil {
		t.Fatalf("GetMergeToolConfig() error = %v", err)
	}
	if len(info.Tools) != 2 {
		t.Fatalf("Tools 数量 = %d, want 2（应列出全部候选，不止第一个）", len(info.Tools))
	}
	if info.Tools[0].Tool != "fakea" || info.Tools[0].Label != "FakeMergeA" ||
		info.Tools[1].Tool != "fakeb" || info.Tools[1].Label != "FakeMergeB" {
		t.Fatalf("Tools = %+v, want fakea/FakeMergeA 与 fakeb/FakeMergeB", info.Tools)
	}
	if want := strings.ReplaceAll(fakeA, `\`, `/`); info.Tools[0].Path != want {
		t.Errorf("Tools[0].Path = %q, want 正斜杠形式 %q", info.Tools[0].Path, want)
	}
}
