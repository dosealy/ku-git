package service

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"kugit/internal/gitcli"
)

func TestDiffReviewWorkflow(t *testing.T) {
	dir := t.TempDir()
	git := func(args ...string) string {
		t.Helper()
		c := exec.Command("git", args...)
		c.Dir = dir
		out, err := c.CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %s: %v", args, out, err)
		}
		return string(out)
	}
	write := func(name, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	git("init", "-b", "main")
	git("config", "user.name", "Test")
	git("config", "user.email", "test@example.com")
	git("config", "core.autocrlf", "false")
	mid := strings.Repeat("same\n", 20)
	write("file", "old\n"+mid+"old")
	git("add", ".")
	git("commit", "-m", "base")
	git("checkout", "-b", "side")
	write("side", "side")
	git("add", ".")
	git("commit", "-m", "side")
	a := strings.TrimSpace(git("rev-parse", "HEAD"))
	git("checkout", "main")
	write("main", "main")
	git("add", ".")
	git("commit", "-m", "main")
	b := strings.TrimSpace(git("rev-parse", "HEAD"))
	svc := NewRepoService(gitcli.NewRunner(""))
	for mode, want := range map[string]int{"base": 1, "direct": 2} {
		files, err := svc.ListCompareFiles(dir, a, b, mode)
		if err != nil || len(files) != want {
			t.Fatalf("%s: %v %v", mode, files, err)
		}
	}
	write("file", "new\n"+mid+"new")
	d, err := svc.DiffFile(dir, "file", false)
	if err != nil || len(d.Hunks) != 2 {
		t.Fatalf("working diff: %v %v", d, err)
	}
	checkTexts := func(path, mode, a, b, left, right string) {
		t.Helper()
		pair, err := svc.FullDiffTexts(dir, path, mode, a, b)
		if err != nil || pair.Original != left || pair.Modified != right {
			t.Fatalf("%s %s: %#v %v", mode, path, pair, err)
		}
	}
	checkTexts("file", "worktree", "", "", "old\n"+mid+"old", "new\n"+mid+"new")
	checkTexts("main", "base", a, b, "", "main")
	checkTexts("side", "direct", a, b, "side", "")
	checkTexts("main", "commit", "", b, "", "main")
	if err := svc.ApplyDiffHunk(dir, "file", false, d.PatchID, 1); err != nil {
		t.Fatal(err)
	}
	checkTexts("file", "index", "", "", "old\n"+mid+"old", "old\n"+mid+"new")
	if got := git("show", ":file"); got != "old\n"+mid+"new" {
		t.Fatalf("unexpected index: %q", got)
	}
	if err := svc.ApplyDiffHunk(dir, "file", false, d.PatchID, 0); err == nil {
		t.Fatal("accepted stale patch")
	}
	d, err = svc.DiffFile(dir, "file", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.ApplyDiffHunk(dir, "file", true, d.PatchID, 0); err != nil {
		t.Fatal(err)
	}
	if diff := git("diff", "--cached"); diff != "" {
		t.Fatal(diff)
	}
	write("new space.txt", "untracked content\n")
	checkTexts("new space.txt", "new", "", "", "", "untracked content\n")
	git("stash", "push", "-u")
	sha := strings.TrimSpace(git("rev-parse", "stash"))
	checkTexts("file", "stash", sha, sha, "old\n"+mid+"old", "new\n"+mid+"new")
	checkTexts("new space.txt", "untracked", sha, sha, "", "untracked content\n")
	files, err := svc.ListCompareFiles(dir, sha, sha, "stash")
	if err != nil || len(files) != 2 {
		t.Fatalf("stash: %v %v", files, err)
	}
	d, err = svc.DiffFileBetween(dir, sha, sha, "new space.txt", "untracked")
	if err != nil || len(d.Hunks) != 1 || d.Hunks[0].Lines[0].Content != "untracked content" {
		t.Fatalf("untracked diff: %v %v", d, err)
	}
	if out := git("status", "--porcelain"); out != "" {
		t.Fatal(out)
	}
	t.Run("adjacent visual changes share one Git hunk", func(t *testing.T) {
		const name = "settings.yaml"
		lines := make([]string, 120)
		for i := range lines {
			lines[i] = fmt.Sprintf("setting_%03d: 100\n", i+1)
		}
		original := strings.Join(lines, "")
		write(name, original)
		git("add", "--", name)
		git("commit", "-m", "settings")
		lines[67] = "setting_068: 240\n"
		lines[70] = "setting_071: 320\n"
		valuesOnly := strings.Join(lines, "")
		var inserted strings.Builder
		for i := 0; i < 10; i++ {
			fmt.Fprintf(&inserted, "extra_%02d: true\n", i)
		}
		modified := strings.Join(lines[:12], "") + inserted.String() + strings.Join(lines[12:], "")
		write(name, modified)
		patch, err := svc.DiffFile(dir, name, false)
		if err != nil || len(patch.Hunks) != 2 {
			t.Fatalf("expected two Git hunks: %v %v", patch, err)
		}
		checkTexts(name, "worktree", "", "", original, modified)
		if err := svc.ApplyDiffHunk(dir, name, false, patch.PatchID, 1); err != nil {
			t.Fatal(err)
		}
		if got := git("show", ":"+name); got != valuesOnly {
			t.Fatal("index must contain both adjacent edits and no insertions")
		}
		if err := svc.ApplyDiffHunk(dir, name, false, patch.PatchID, 0); err == nil {
			t.Fatal("accepted stale hunk")
		}
		staged, err := svc.DiffFile(dir, name, true)
		if err != nil || len(staged.Hunks) != 1 {
			t.Fatalf("unexpected staged patch: %v %v", staged, err)
		}
		if err := svc.ApplyDiffHunk(dir, name, true, staged.PatchID, 0); err != nil {
			t.Fatal(err)
		}
		if git("show", ":"+name) != original {
			t.Fatal("unstaging must restore original index")
		}
		body, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(body) != modified {
			t.Fatal("worktree changed")
		}
	})

}
