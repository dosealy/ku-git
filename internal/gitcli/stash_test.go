package gitcli

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestStashRoundtrip(t *testing.T) {
	dir, _, _, _, _ := initLogTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	// Dirty the working tree so there's something to stash.
	if err := os.WriteFile(filepath.Join(dir, "file.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := r.StashPush(ctx, dir, "my stash", false); err != nil {
		t.Fatalf("StashPush() error = %v", err)
	}

	entries, err := r.ListStash(ctx, dir)
	if err != nil {
		t.Fatalf("ListStash() error = %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("len(entries) = %d, want 1", len(entries))
	}
	e := entries[0]
	if e.Index != 0 {
		t.Errorf("Index = %d, want 0", e.Index)
	}
	if e.Description != "my stash" {
		t.Errorf("Description = %q, want %q (custom -m message)", e.Description, "my stash")
	}
	if e.SHA == "" {
		t.Error("SHA is empty")
	}

	// Apply restores the change but keeps the entry.
	if err := r.StashApply(ctx, dir, 0); err != nil {
		t.Fatalf("StashApply() error = %v", err)
	}
	content, err := os.ReadFile(filepath.Join(dir, "file.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if s := string(content); s != "dirty\n" && s != "dirty\r\n" {
		t.Errorf("after apply file.txt = %q, want %q", s, "dirty\n")
	}

	// Drop removes the entry.
	if err := r.StashDrop(ctx, dir, 0); err != nil {
		t.Fatalf("StashDrop() error = %v", err)
	}
	entries, err = r.ListStash(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("after drop len(entries) = %d, want 0", len(entries))
	}
}

func TestStashPushIncludeUntracked(t *testing.T) {
	dir, _, _, _, _ := initLogTestRepo(t)
	r := NewRunner("")
	ctx := context.Background()

	if err := os.WriteFile(filepath.Join(dir, "untracked.txt"), []byte("new\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Default: git sees nothing stash-worthy (only an untracked file) and
	// no-ops with "No local changes to save" — exit 0, no error, no entry.
	if err := r.StashPush(ctx, dir, "no untracked", false); err != nil {
		t.Fatalf("StashPush(includeUntracked=false) unexpected error = %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "untracked.txt")); err != nil {
		t.Fatalf("untracked.txt should still be on disk after a no-op stash: %v", err)
	}
	if entries, err := r.ListStash(ctx, dir); err != nil || len(entries) != 0 {
		t.Fatalf("ListStash() = %+v, err = %v; want no entry from the no-op stash", entries, err)
	}

	// includeUntracked=true: the file is swept up and removed from the worktree.
	if err := r.StashPush(ctx, dir, "with untracked", true); err != nil {
		t.Fatalf("StashPush(includeUntracked=true) error = %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "untracked.txt")); !os.IsNotExist(err) {
		t.Fatalf("untracked.txt should have been stashed away, stat err = %v", err)
	}

	entries, err := r.ListStash(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Description != "with untracked" {
		t.Fatalf("ListStash() = %+v, want one entry \"with untracked\"", entries)
	}
}

func TestParseStashSubject(t *testing.T) {
	cases := []struct {
		subject, branch, desc string
	}{
		{"WIP on main: 1a2b3c4 add feature", "main", "1a2b3c4 add feature"},
		{"On dev: custom message here", "dev", "custom message here"},
		{"some random text", "", "some random text"},
	}
	for _, c := range cases {
		branch, desc := parseStashSubject(c.subject)
		if branch != c.branch || desc != c.desc {
			t.Errorf("parseStashSubject(%q) = (%q, %q), want (%q, %q)",
				c.subject, branch, desc, c.branch, c.desc)
		}
	}
}
