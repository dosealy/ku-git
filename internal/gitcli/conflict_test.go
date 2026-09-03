package gitcli

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 内置冲突解决器的后端闭环：读出带标记的冲突内容 → 写回解决结果 →
// index 里的 stage 1/2/3 必须消失、工作区文件内容与写入一致。
func TestReadConflictFileAndResolve(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	if got := unresolvedPaths(t, dir); got == "" {
		t.Fatal("预置的冲突仓库没有未解决条目，测试前置失败")
	}

	content, err := r.ReadConflictFile(ctx, dir, "file.txt")
	if err != nil {
		t.Fatalf("ReadConflictFile() error = %v", err)
	}
	for _, marker := range []string{"<<<<<<<", "=======", ">>>>>>>"} {
		if !strings.Contains(content, marker) {
			t.Fatalf("ReadConflictFile() 内容缺少冲突标记 %s:\n%s", marker, content)
		}
	}

	resolved := "resolved line\n"
	if err := r.ResolveConflictContent(ctx, dir, "file.txt", resolved); err != nil {
		t.Fatalf("ResolveConflictContent() error = %v", err)
	}
	if got := unresolvedPaths(t, dir); got != "" {
		t.Errorf("解决后仍有未解决条目:\n%s", got)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "file.txt")); err != nil || string(data) != resolved {
		t.Errorf("工作区文件内容 = %q, %v；应为 %q", string(data), err, resolved)
	}
}

// path 来自前端，必须当不可信输入：绝对路径、.. 穿越、~ 一律拒绝，
// 且拒绝时不能产生任何副作用（仓库外不落文件）。
func TestConflictPathTraversalRejected(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()
	outside := filepath.Join(filepath.Dir(dir), "escaped.txt")

	for _, bad := range []string{"../escaped.txt", "a/../../escaped.txt", "~escaped.txt"} {
		if _, err := r.ReadConflictFile(ctx, dir, bad); err == nil {
			t.Errorf("ReadConflictFile(%q) 应拒绝越界路径", bad)
		}
		if err := r.ResolveConflictContent(ctx, dir, bad, "x"); err == nil {
			t.Errorf("ResolveConflictContent(%q) 应拒绝越界路径", bad)
		}
	}
	if _, err := os.Stat(outside); !os.IsNotExist(err) {
		t.Errorf("越界路径在仓库外产生了文件：%s", outside)
	}
}

// git-mergetool 留下的临时文件（`*_BACKUP_<pid>` 等）是未跟踪文件，
// `git merge --abort` 不会动它们——AbortMerge 必须一并清掉；名字不
// 符合 mergetool 命名模式（无 PID 后缀）的未跟踪文件必须原样保留。
func TestAbortMergeCleansMergetoolLeftovers(t *testing.T) {
	dir := initMergetoolTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	leftovers := []string{
		"file.txt_BACKUP_123",
		"file.txt_BASE_123",
		"file.txt_LOCAL_123",
		"file.txt_REMOTE_123",
		"README_BACKUP_249",
		"src/main_LOCAL_999.c",
		"notes_REMOTE_RCONFL_42.md",
	}
	if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range leftovers {
		if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(name)), []byte("junk"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	keep := []string{"keepme.txt", "notes_LOCAL_v2.txt", "real_LOCAL_12ab.txt"}
	for _, name := range keep {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("real"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	if err := r.AbortMerge(ctx, dir); err != nil {
		t.Fatalf("AbortMerge() error = %v", err)
	}
	if fileExists(filepath.Join(dir, ".git", "MERGE_HEAD")) {
		t.Error("中止后 MERGE_HEAD 仍存在，合并状态未清除")
	}
	for _, name := range leftovers {
		if fileExists(filepath.Join(dir, filepath.FromSlash(name))) {
			t.Errorf("mergetool 残留文件未被清理：%s", name)
		}
	}
	for _, name := range keep {
		if !fileExists(filepath.Join(dir, name)) {
			t.Errorf("无辜的未跟踪文件被误删：%s", name)
		}
	}
}
