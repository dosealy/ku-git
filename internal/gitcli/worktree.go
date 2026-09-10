package gitcli

import (
	"context"
	"os"
	"path/filepath"
	"strings"

	"kugit/internal/i18n"
)

// Worktree is one row of `git worktree list --porcelain`.
type Worktree struct {
	Path      string `json:"path"`      // absolute working tree path
	Head      string `json:"head"`      // HEAD sha ("" for detached? porcelain always prints it)
	Branch    string `json:"branch"`    // full ref name, "" when bare/detached
	Detached  bool   `json:"detached"`
	Bare      bool   `json:"bare"`
	IsMain    bool   `json:"isMain"`    // the primary working tree (first row)
}

// ListWorktrees returns all working trees of the repo. The first entry is
// the main worktree by git's convention.
func (r *Runner) ListWorktrees(ctx context.Context, dir string) ([]Worktree, error) {
	res, err := r.Run(ctx, dir, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	wts := []Worktree{}
	var cur *Worktree
	flush := func() {
		if cur != nil {
			wts = append(wts, *cur)
			cur = nil
		}
	}
	for _, line := range strings.Split(strings.TrimRight(string(res.Stdout), "\n"), "\n") {
		switch {
		case strings.HasPrefix(line, "worktree "):
			flush()
			cur = &Worktree{Path: strings.TrimPrefix(line, "worktree ")}
		case cur == nil:
			continue
		case strings.HasPrefix(line, "HEAD "):
			cur.Head = strings.TrimPrefix(line, "HEAD ")
		case strings.HasPrefix(line, "branch "):
			cur.Branch = strings.TrimPrefix(line, "branch ")
		case line == "detached":
			cur.Detached = true
		case line == "bare":
			cur.Bare = true
		}
	}
	flush()
	if len(wts) > 0 {
		wts[0].IsMain = true
	}
	return wts, nil
}

// AddWorktree creates a new working tree at path checking out ref
// (branch name or sha). `git worktree add <path> <ref>`.
func (r *Runner) AddWorktree(ctx context.Context, dir, path, ref string) error {
	if err := validateRefArg("path", path); err != nil {
		return err
	}
	if err := validateRefArg("branch or commit", ref); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "worktree", "add", "--", path, ref)
	return err
}

// RemoveWorktree deletes the working tree at path (`git worktree remove`).
func (r *Runner) RemoveWorktree(ctx context.Context, dir, path string) error {
	if err := validateRefArg("path", path); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "worktree", "remove", "--", path)
	return err
}

// InitRepository 在 dir 下执行 `git init`，把它变成一个空仓库。
// AddRepoToList 之前调用，让"非 git 目录"也能一步变成可用仓库。
func (r *Runner) InitRepository(ctx context.Context, dir string) error {
	_, err := r.RunAsUser(ctx, dir, "init")
	return err
}

// ReadGitignore returns the repo's .gitignore content ("" when absent).
func (r *Runner) ReadGitignore(ctx context.Context, dir string) (string, error) {
	res, err := r.Run(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	root := strings.TrimSpace(string(res.Stdout))
	data, err := os.ReadFile(filepath.Join(root, ".gitignore"))
	if os.IsNotExist(err) {
		return "", nil
	}
	return string(data), err
}

// WriteGitignore replaces the repo's .gitignore with content.
func (r *Runner) WriteGitignore(ctx context.Context, dir, content string) error {
	res, err := r.Run(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return err
	}
	root := strings.TrimSpace(string(res.Stdout))
	if root == "" {
		return i18n.New("git.worktree.repo_root_missing")
	}
	return os.WriteFile(filepath.Join(root, ".gitignore"), []byte(content), 0o644)
}

// AddToGitignore appends pattern (and ensures a trailing newline before
// it) to the repo's .gitignore, creating the file when absent.
func (r *Runner) AddToGitignore(ctx context.Context, dir, pattern string) error {
	content, err := r.ReadGitignore(ctx, dir)
	if err != nil {
		return err
	}
	// 去重：完全相同的行不重复追加。
	for _, line := range strings.Split(content, "\n") {
		if strings.TrimSpace(line) == pattern {
			return nil
		}
	}
	if content != "" && !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	content += pattern + "\n"
	return r.WriteGitignore(ctx, dir, content)
}
