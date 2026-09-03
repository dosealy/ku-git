package gitcli

import (
	"context"
	"strings"
)

// Decoration is one ref pointing at a commit, for the commit graph's row
// labels (like `git log --decorate`): local branch tips, remote-tracking
// branch tips and tags. Annotated tags dereference to their commit sha so
// every decoration lands on a row actually visible in the graph.
type Decoration struct {
	Name string `json:"name"`
	SHA  string `json:"sha"`
	Kind string `json:"kind"` // "local" | "remote" | "tag"
}

// ListDecorations returns every branch/tag decoration in one for-each-ref
// call (a single git process, refs-only — no working-tree scan). A commit
// can carry several decorations (local dev + remote origin/dev + tag v1.0).
func (r *Runner) ListDecorations(ctx context.Context, dir string) ([]Decoration, error) {
	res, err := r.Run(ctx, dir, "for-each-ref",
		"--format=%(objectname)%09%(*objectname)%09%(refname)",
		"refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	deco := []Decoration{}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) < 3 {
			continue
		}
		sha := fields[1] // *objectname: the dereferenced commit for annotated tags
		if sha == "" {
			sha = fields[0] // lightweight tags and branch tips point directly
		}
		var kind, name string
		switch {
		case strings.HasPrefix(fields[2], "refs/heads/"):
			kind = "local"
			name = strings.TrimPrefix(fields[2], "refs/heads/")
		case strings.HasPrefix(fields[2], "refs/remotes/"):
			// Skip the symbolic "origin/HEAD" entries: objectname points at
			// the remote's default branch tip, duplicating that branch's
			// own label under a useless "origin" name.
			if strings.HasSuffix(fields[2], "/HEAD") {
				continue
			}
			kind = "remote"
			name = strings.TrimPrefix(fields[2], "refs/remotes/")
		case strings.HasPrefix(fields[2], "refs/tags/"):
			kind = "tag"
			name = strings.TrimPrefix(fields[2], "refs/tags/")
		default:
			continue
		}
		deco = append(deco, Decoration{Name: name, SHA: sha, Kind: kind})
	}
	return deco, nil
}
