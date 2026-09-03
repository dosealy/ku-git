package gitcli

import (
	"testing"

	"fast-git/internal/gitmodel"
)

func TestParseStatusOrdinaryAndUntracked(t *testing.T) {
	// Simulates `git status --porcelain=v2 --branch --ahead-behind -z` output,
	// NUL-joined the way -z produces it.
	records := []string{
		"# branch.oid abc123",
		"# branch.head main",
		"# branch.upstream origin/main",
		"# branch.ab +2 -1",
		"1 M. N... 100644 100644 100644 aaa bbb staged.go",
		"1 .M N... 100644 100644 100644 aaa bbb unstaged.go",
		"1 MM N... 100644 100644 100644 aaa bbb both.go",
		"? new.go",
		"! ignored.log",
	}
	output := []byte(joinNul(records) + "\x00")

	result, err := ParseStatus(output)
	if err != nil {
		t.Fatalf("ParseStatus() error = %v", err)
	}

	if result.Branch != "main" {
		t.Errorf("Branch = %q, want %q", result.Branch, "main")
	}
	if result.Upstream != "origin/main" {
		t.Errorf("Upstream = %q, want %q", result.Upstream, "origin/main")
	}
	if result.Ahead != 2 || result.Behind != 1 {
		t.Errorf("Ahead/Behind = %d/%d, want 2/1", result.Ahead, result.Behind)
	}
	if len(result.Entries) != 5 {
		t.Fatalf("len(Entries) = %d, want 5", len(result.Entries))
	}

	want := []gitmodel.StatusEntry{
		{Path: "staged.go", IndexState: 'M', WorkState: '.', Staged: true, Unstaged: false},
		{Path: "unstaged.go", IndexState: '.', WorkState: 'M', Staged: false, Unstaged: true},
		{Path: "both.go", IndexState: 'M', WorkState: 'M', Staged: true, Unstaged: true},
		{Path: "new.go", Untracked: true},
		{Path: "ignored.log", Ignored: true},
	}
	for i, w := range want {
		got := result.Entries[i]
		if got != w {
			t.Errorf("Entries[%d] = %+v, want %+v", i, got, w)
		}
	}
}

func TestParseStatusRename(t *testing.T) {
	records := []string{
		"# branch.head main",
		"2 R. N... 100644 100644 100644 aaa bbb R100 new_name.go",
		"old_name.go",
	}
	output := []byte(joinNul(records) + "\x00")

	result, err := ParseStatus(output)
	if err != nil {
		t.Fatalf("ParseStatus() error = %v", err)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("len(Entries) = %d, want 1", len(result.Entries))
	}
	got := result.Entries[0]
	if got.Path != "new_name.go" || got.OrigPath != "old_name.go" {
		t.Errorf("Path/OrigPath = %q/%q, want %q/%q", got.Path, got.OrigPath, "new_name.go", "old_name.go")
	}
	if !got.Staged {
		t.Error("Staged = false, want true for R. rename")
	}
}

func TestParseStatusUnmergedConflict(t *testing.T) {
	records := []string{
		"# branch.head main",
		"u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.go",
	}
	output := []byte(joinNul(records) + "\x00")

	result, err := ParseStatus(output)
	if err != nil {
		t.Fatalf("ParseStatus() error = %v", err)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("len(Entries) = %d, want 1", len(result.Entries))
	}
	got := result.Entries[0]
	if got.Path != "conflict.go" || !got.Conflicted {
		t.Errorf("Entries[0] = %+v, want Path=conflict.go Conflicted=true", got)
	}
}

func TestParseStatusEmpty(t *testing.T) {
	result, err := ParseStatus([]byte{})
	if err != nil {
		t.Fatalf("ParseStatus() error = %v", err)
	}
	if len(result.Entries) != 0 {
		t.Errorf("len(Entries) = %d, want 0", len(result.Entries))
	}
	if result.Entries == nil {
		t.Error("Entries = nil, want non-nil empty slice (a nil slice serializes to JSON null, which crashes the frontend's .length/.map access)")
	}
}

func joinNul(records []string) string {
	out := ""
	for i, r := range records {
		if i > 0 {
			out += "\x00"
		}
		out += r
	}
	return out
}
