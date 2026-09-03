package gitcli

import (
	"strings"
	"testing"

	"fast-git/internal/gitmodel"
)

func TestParseDiffSingleHunk(t *testing.T) {
	raw := strings.Join([]string{
		"diff --git a/foo.go b/foo.go",
		"index aaa..bbb 100644",
		"--- a/foo.go",
		"+++ b/foo.go",
		"@@ -1,3 +1,4 @@",
		" package main",
		"-func old() {}",
		"+func new() {}",
		"+func extra() {}",
		" ",
		"",
	}, "\n")

	diff := ParseDiff("foo.go", []byte(raw))

	if diff.Path != "foo.go" {
		t.Errorf("Path = %q, want %q", diff.Path, "foo.go")
	}
	if diff.Binary {
		t.Error("Binary = true, want false")
	}
	if len(diff.Hunks) != 1 {
		t.Fatalf("len(Hunks) = %d, want 1", len(diff.Hunks))
	}

	h := diff.Hunks[0]
	if h.OldStart != 1 || h.OldLines != 3 || h.NewStart != 1 || h.NewLines != 4 {
		t.Errorf("hunk range = -%d,%d +%d,%d, want -1,3 +1,4", h.OldStart, h.OldLines, h.NewStart, h.NewLines)
	}

	wantLines := []gitmodel.DiffLine{
		{Type: gitmodel.DiffLineContext, Content: "package main", OldLineNo: 1, NewLineNo: 1},
		{Type: gitmodel.DiffLineDel, Content: "func old() {}", OldLineNo: 2},
		{Type: gitmodel.DiffLineAdd, Content: "func new() {}", NewLineNo: 2},
		{Type: gitmodel.DiffLineAdd, Content: "func extra() {}", NewLineNo: 3},
		{Type: gitmodel.DiffLineContext, Content: "", OldLineNo: 3, NewLineNo: 4},
	}
	if len(h.Lines) != len(wantLines) {
		t.Fatalf("len(Lines) = %d, want %d", len(h.Lines), len(wantLines))
	}
	for i, w := range wantLines {
		if h.Lines[i] != w {
			t.Errorf("Lines[%d] = %+v, want %+v", i, h.Lines[i], w)
		}
	}
}

func TestParseDiffBinary(t *testing.T) {
	raw := "diff --git a/img.png b/img.png\nindex aaa..bbb 100644\nBinary files a/img.png and b/img.png differ\n"
	diff := ParseDiff("img.png", []byte(raw))
	if !diff.Binary {
		t.Error("Binary = false, want true")
	}
	if len(diff.Hunks) != 0 {
		t.Errorf("len(Hunks) = %d, want 0", len(diff.Hunks))
	}
}

func TestParseDiffMultipleHunks(t *testing.T) {
	raw := strings.Join([]string{
		"diff --git a/foo.go b/foo.go",
		"--- a/foo.go",
		"+++ b/foo.go",
		"@@ -1,2 +1,2 @@",
		"-a",
		"+A",
		" b",
		"@@ -10,2 +10,2 @@",
		"-x",
		"+X",
		" y",
		"",
	}, "\n")

	diff := ParseDiff("foo.go", []byte(raw))
	if len(diff.Hunks) != 2 {
		t.Fatalf("len(Hunks) = %d, want 2", len(diff.Hunks))
	}
	if diff.Hunks[1].OldStart != 10 {
		t.Errorf("Hunks[1].OldStart = %d, want 10", diff.Hunks[1].OldStart)
	}
}
