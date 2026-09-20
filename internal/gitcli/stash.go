package gitcli

import (
	"context"
	"strconv"
	"strings"
)

// StashEntry is one entry from `git stash list`. BranchName is where the
// stash was created (parsed from the "WIP on branch" subject), kept for
// display only — applying works off the reflog-style index.
type StashEntry struct {
	Index       int    `json:"index"`
	SHA         string `json:"sha"`
	BranchName  string `json:"branchName"`
	Description string `json:"description"`
	Date        string `json:"date"`
}

// ListStash lists all stash entries (newest first), parsed from
// `git stash list --format=...`. Empty output means no stashes; an error
// propagates as usual.
func (r *Runner) ListStash(ctx context.Context, dir string) ([]StashEntry, error) {
	res, err := r.Run(ctx, dir, "stash", "list", "--format=%H%n%gd%n%gs%n%ci")
	if err != nil {
		return nil, err
	}
	entries := []StashEntry{}
	lines := strings.Split(strings.TrimRight(string(res.Stdout), "\n"), "\n")
	// Records of 4 lines each: sha, reflog selector ("stash@{0}"),
	// subject, committer date (ISO).
	for i := 0; i+3 < len(lines); i += 4 {
		sha, selector, subject, date := lines[i], lines[i+1], lines[i+2], lines[i+3]
		idx := -1
		if start := strings.Index(selector, "@{"); start >= 0 {
			if n, err := strconv.Atoi(strings.TrimSuffix(selector[start+2:], "}")); err == nil {
				idx = n
			}
		}
		branch, desc := parseStashSubject(subject)
		entries = append(entries, StashEntry{
			Index:       idx,
			SHA:         sha,
			BranchName:  branch,
			Description: desc,
			Date:        date,
		})
	}
	return entries, nil
}

// parseStashSubject splits a stash subject into the base-branch and the
// user part. Git formats auto-created stashes as
// "WIP on <branch>: <prevSubject>" and `git stash push -m` ones as
// "On <branch>: <message>". Anything that doesn't match falls back to
// the whole subject as the description.
func parseStashSubject(subject string) (branch, desc string) {
	for _, prefix := range []string{"WIP on ", "On "} {
		if rest, ok := strings.CutPrefix(subject, prefix); ok {
			if i := strings.Index(rest, ": "); i >= 0 {
				return rest[:i], rest[i+2:]
			}
			return rest, ""
		}
	}
	return "", subject
}

// StashPush saves the working tree + index into a new stash entry
// (`git stash push`). An empty message lets git generate its default
// "WIP on <branch>" subject. includeUntracked adds --include-untracked,
// since like git itself, untracked files are NOT stashed by default.
func (r *Runner) StashPush(ctx context.Context, dir, message string, includeUntracked bool) error {
	args := []string{"stash", "push"}
	if includeUntracked {
		args = append(args, "--include-untracked")
	}
	if message != "" {
		args = append(args, "-m", message)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// StashApply restores the stash at index into the working tree but keeps
// the entry in the stash list.
func (r *Runner) StashApply(ctx context.Context, dir string, index int) error {
	_, err := r.RunAsUser(ctx, dir, "stash", "apply", stashRef(index))
	return err
}

// StashPop restores the stash at index and drops it from the list. If the
// working tree conflicts, git keeps the entry — exactly the safety we want.
func (r *Runner) StashPop(ctx context.Context, dir string, index int) error {
	_, err := r.RunAsUser(ctx, dir, "stash", "pop", stashRef(index))
	return err
}

// StashDrop discards the stash at index without touching the working tree.
func (r *Runner) StashDrop(ctx context.Context, dir string, index int) error {
	_, err := r.RunAsUser(ctx, dir, "stash", "drop", stashRef(index))
	return err
}

func stashRef(index int) string {
	return "stash@{" + strconv.Itoa(index) + "}"
}
