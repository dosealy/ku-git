package gitcli

import (
	"context"
	"strings"
	"testing"
)

// TestListDecorations verifies the three ref kinds (local branch,
// remote-tracking branch, tag) plus the annotated-tag dereference and the
// symbolic remote HEAD skip, on a repo with all of them present.
func TestListDecorations(t *testing.T) {
	dir, _, _, _, mergeSHA := initLogTestRepo(t)
	r := NewRunner("")

	// A remote-tracking ref and tags: lightweight on the tip, annotated on
	// the root. git init's default branch may be main or master — resolve
	// whatever HEAD's short name is instead of hardcoding.
	ctx := context.Background()
	headRes, err := r.Run(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	headBranch := strings.TrimSpace(string(headRes.Stdout))
	mustRun := func(args ...string) {
		t.Helper()
		if _, err := r.RunAsUser(ctx, dir, args...); err != nil {
			t.Fatalf("git %v failed: %v", args, err)
		}
	}
	mustRun("update-ref", "refs/remotes/origin/"+headBranch, mergeSHA)
	mustRun("tag", "v-light", mergeSHA)
	mustRun("tag", "-a", "-m", "annotated", "v-annot", mergeSHA)
	// Symbolic remote HEAD: must be skipped even though it resolves to a commit.
	mustRun("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/"+headBranch)

	deco, err := r.ListDecorations(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}

	type key struct{ kind, name string }
	byKey := map[key]string{}
	for _, d := range deco {
		byKey[key{d.Kind, d.Name}] = d.SHA
	}

	// Local branch tips.
	if sha, ok := byKey[key{"local", headBranch}]; !ok || sha != mergeSHA {
		t.Errorf("local branch %s => %q, want %q", headBranch, sha, mergeSHA)
	}
	if _, ok := byKey[key{"local", "feature"}]; !ok {
		t.Errorf("local branch feature missing: %v", byKey)
	}
	// Remote-tracking branch, minus the symbolic HEAD entry.
	if sha, ok := byKey[key{"remote", "origin/" + headBranch}]; !ok || sha != mergeSHA {
		t.Errorf("remote origin/%s => %q, want %q", headBranch, sha, mergeSHA)
	}
	if _, ok := byKey[key{"remote", "origin"}]; ok {
		t.Errorf("symbolic remote HEAD should be skipped: %v", byKey)
	}
	// Lightweight tag points directly; annotated tag must dereference to
	// the same commit sha, not the tag object's own sha.
	if sha, ok := byKey[key{"tag", "v-light"}]; !ok || sha != mergeSHA {
		t.Errorf("lightweight tag => %q, want %q", sha, mergeSHA)
	}
	if sha, ok := byKey[key{"tag", "v-annot"}]; !ok || sha != mergeSHA {
		t.Errorf("annotated tag should dereference to %q, got %q", mergeSHA, sha)
	}
}
