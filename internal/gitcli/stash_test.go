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

	if err := r.StashPush(ctx, dir, "my stash"); err != nil {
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
