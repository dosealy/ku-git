package gitcli

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"kugit/internal/i18n"
)

// BranchAheadBehind reports the current branch name, its upstream (if any),
// and how many commits it's ahead/behind that upstream. It only touches
// refs (no working-tree scan), so it stays cheap across many repos — used
// to populate the multi-repo list without paying a full `git status` per repo.
//
// The common case (HEAD on a local branch) is answered by one for-each-ref
// call; spawning a git process is the dominant cost on Windows, so the
// multi-step lookup below is only the fallback for detached HEAD and
// repositories without any commit.
func (r *Runner) BranchAheadBehind(ctx context.Context, dir string) (branch, upstream string, ahead, behind int, err error) {
	if branch, upstream, ahead, behind, ok := r.currentBranchTracking(ctx, dir); ok {
		return branch, upstream, ahead, behind, nil
	}
	return r.branchAheadBehindSteps(ctx, dir)
}

// currentBranchTracking reads the checked-out branch and its tracking state
// from one `git for-each-ref refs/heads` call. ok is false when no local
// branch is checked out (detached HEAD, unborn branch) or the call fails, so
// the caller can fall back to the step-by-step lookup.
func (r *Runner) currentBranchTracking(ctx context.Context, dir string) (branch, upstream string, ahead, behind int, ok bool) {
	res, err := r.Run(ctx, dir, "for-each-ref",
		"--format=%(HEAD)%09%(refname)%09%(upstream)%09%(upstream:track,nobracket)", "refs/heads")
	if err != nil {
		return "", "", 0, 0, false
	}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		fields := strings.SplitN(strings.TrimRight(line, "\r"), "\t", 4)
		if len(fields) < 4 || fields[0] != "*" {
			continue
		}
		branch = strings.TrimPrefix(fields[1], "refs/heads/")
		track := fields[3]
		// A configured upstream that no longer exists counts as "no upstream".
		if fields[2] == "" || strings.Contains(track, "gone") {
			return branch, "", 0, 0, true
		}
		upstream = strings.TrimPrefix(strings.TrimPrefix(fields[2], "refs/remotes/"), "refs/heads/")
		// track is "", "ahead N", "behind M" or "ahead N, behind M".
		for _, part := range strings.Split(track, ",") {
			f := strings.Fields(part)
			if len(f) != 2 {
				continue
			}
			n, convErr := strconv.Atoi(f[1])
			if convErr != nil {
				continue
			}
			switch f[0] {
			case "ahead":
				ahead = n
			case "behind":
				behind = n
			}
		}
		return branch, upstream, ahead, behind, true
	}
	return "", "", 0, 0, false
}

// branchAheadBehindSteps is the general lookup: it also handles detached HEAD
// and unborn branches, at the price of up to three git invocations.
func (r *Runner) branchAheadBehindSteps(ctx context.Context, dir string) (branch, upstream string, ahead, behind int, err error) {
	res, err := r.Run(ctx, dir, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		// 空仓库（unborn HEAD）还没有任何提交，rev-parse 解析不了 HEAD；
		// symbolic-ref 仍能读出分支名。这属于正常状态而非错误。
		symRes, symErr := r.Run(ctx, dir, "symbolic-ref", "--short", "HEAD")
		if symErr != nil {
			return "", "", 0, 0, err
		}
		return strings.TrimSpace(string(symRes.Stdout)), "", 0, 0, nil
	}
	branch = strings.TrimSpace(string(res.Stdout))

	upRes, upErr := r.Run(ctx, dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
	if upErr != nil {
		// No upstream configured is a normal state, not an error.
		return branch, "", 0, 0, nil
	}
	upstream = strings.TrimSpace(string(upRes.Stdout))

	countRes, err := r.Run(ctx, dir, "rev-list", "--left-right", "--count", "HEAD...@{u}")
	if err != nil {
		return branch, upstream, 0, 0, err
	}
	fields := strings.Fields(strings.TrimSpace(string(countRes.Stdout)))
	if len(fields) == 2 {
		ahead, _ = strconv.Atoi(fields[0])
		behind, _ = strconv.Atoi(fields[1])
	}
	return branch, upstream, ahead, behind, nil
}

// ListRemoteTrackingBranches lists refs/remotes branches (e.g. "origin/main"),
// excluding each remote's symbolic HEAD pointer.
//
// Uses the full refname (not %(refname:short)) to detect the HEAD ref:
// git's short form abbreviates "refs/remotes/origin/HEAD" down to just
// "origin" (no "/HEAD" suffix survives), so filtering on the short form
// would let a fake "origin" branch entry through.
func (r *Runner) ListRemoteTrackingBranches(ctx context.Context, dir string) ([]string, error) {
	res, err := r.Run(ctx, dir, "for-each-ref", "--format=%(refname)", "refs/remotes")
	if err != nil {
		return nil, err
	}
	var branches []string
	for _, line := range strings.Split(strings.TrimSpace(string(res.Stdout)), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasSuffix(line, "/HEAD") {
			continue
		}
		branches = append(branches, strings.TrimPrefix(line, "refs/remotes/"))
	}
	return branches, nil
}

// SetUpstream sets the current branch's upstream tracking ref (equivalent to
// `git branch --set-upstream-to=<remoteBranch>`).
func (r *Runner) SetUpstream(ctx context.Context, dir, remoteBranch string) error {
	if err := validateRefArg("remote branch", remoteBranch); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "branch", "--set-upstream-to="+remoteBranch)
	return err
}

// SetUpstreamTo sets branch's upstream tracking ref (equivalent to
// `git branch --set-upstream-to=<remoteBranch> <branch>`). Used for non-current
// branches from the branch tree's right-click menu.
func (r *Runner) SetUpstreamTo(ctx context.Context, dir, branch, remoteBranch string) error {
	if err := validateRefArg("remote branch", remoteBranch); err != nil {
		return err
	}
	if err := validateRefArg("branch name", branch); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "branch", "--set-upstream-to="+remoteBranch, "--", branch)
	return err
}

// UnsetUpstream removes branch's upstream tracking ref (equivalent to
// `git branch --unset-upstream <branch>`).
func (r *Runner) UnsetUpstream(ctx context.Context, dir, branch string) error {
	if err := validateRefArg("branch name", branch); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "branch", "--unset-upstream", "--", branch)
	return err
}

// LocalBranch is one entry from `git for-each-ref refs/heads`, including its
// upstream tracking state (upstream name + ahead/behind counts).
type LocalBranch struct {
	Name     string
	IsHead   bool
	Upstream string
	Ahead    int
	Behind   int
	Date     string // 最近一次提交时间（iso-strict），仅用于排序
}

// ListLocalBranches lists local branches with the current HEAD marked and, when
// an upstream is configured, the ahead/behind commit counts for each branch.
func (r *Runner) ListLocalBranches(ctx context.Context, dir string) ([]LocalBranch, error) {
	res, err := r.Run(ctx, dir, "for-each-ref", "--format=%(refname:short)%09%(HEAD)%09%(upstream:short)%09%(upstream:track)%09%(committerdate:iso-strict)", "refs/heads")
	if err != nil {
		return nil, err
	}
	// Deliberately not strings.TrimSpace'd on the whole blob: the HEAD column
	// is a meaningful single space for every non-current branch, and
	// TrimSpace would eat that trailing "\t \n" off the last record along
	// with the newline, silently dropping it whenever it isn't HEAD.
	var branches []LocalBranch
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 5)
		if len(fields) < 2 {
			continue
		}
		b := LocalBranch{Name: fields[0], IsHead: fields[1] == "*"}
		if len(fields) >= 3 {
			b.Upstream = fields[2]
		}
		if len(fields) >= 4 {
			b.Ahead, b.Behind = parseTrack(fields[3])
		}
		if len(fields) >= 5 {
			b.Date = fields[4]
		}
		branches = append(branches, b)
	}
	if len(branches) == 0 {
		// 空仓库：refs/heads 下还没有任何 ref（unborn HEAD），但当前分支名
		// 依然存在。合成一条 HEAD 记录，让分支面板显示它而不是空白。
		if symRes, symErr := r.Run(ctx, dir, "symbolic-ref", "--short", "HEAD"); symErr == nil {
			if name := strings.TrimSpace(string(symRes.Stdout)); name != "" {
				branches = append(branches, LocalBranch{Name: name, IsHead: true})
			}
		}
	}
	return branches, nil
}

// parseTrack parses `git for-each-ref %(upstream:track)` output like
// "[ahead 2, behind 1]" (or just "[ahead 2]" / "[behind 1]") into counts.
func parseTrack(track string) (ahead, behind int) {
	s := strings.Trim(track, "[]")
	for _, part := range strings.Split(s, ",") {
		fields := strings.Fields(strings.TrimSpace(part))
		if len(fields) != 2 {
			continue
		}
		n, err := strconv.Atoi(fields[1])
		if err != nil {
			continue
		}
		switch fields[0] {
		case "ahead":
			ahead = n
		case "behind":
			behind = n
		}
	}
	return ahead, behind
}

// Checkout switches the working tree to ref (equivalent to `git checkout <ref>`).
// Git itself refuses the switch (non-zero exit) if it would overwrite
// uncommitted local changes, so no separate dirty-check is needed here.
func (r *Runner) Checkout(ctx context.Context, dir, ref string) error {
	if err := validateRefArg("branch or commit", ref); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "checkout", ref, "--")
	return err
}

// CheckoutRemote creates and switches to a local tracking branch for the given
// remote-tracking branch (e.g. "origin/main"), equivalent to
// `git checkout --track <remoteBranch>`.
func (r *Runner) CheckoutRemote(ctx context.Context, dir, remoteBranch string) error {
	if err := validateRefArg("remote branch", remoteBranch); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "checkout", "--track", remoteBranch, "--")
	return err
}

// CreateBranch creates a new local branch. An empty startPoint branches from
// HEAD.
func (r *Runner) CreateBranch(ctx context.Context, dir, name, startPoint string) error {
	// 空仓库（unborn HEAD）没有任何提交可作为分支起点，`git branch <name>`
	// 会报 "not a valid object name 'HEAD'"。此时唯一有意义的语义是
	// checkout -b：把 unborn HEAD 指到新分支名（相当于重命名当前空分支）。
	if err := validateRefArg("branch name", name); err != nil {
		return err
	}
	if err := validateOptionalRefArg("start point", startPoint); err != nil {
		return err
	}
	if startPoint == "" {
		if _, err := r.Run(ctx, dir, "rev-parse", "--verify", "--quiet", "HEAD"); err != nil {
			_, err := r.RunAsUser(ctx, dir, "checkout", "-b", name, "--")
			return err
		}
	}
	args := []string{"branch", "--", name}
	if startPoint != "" {
		args = append(args, startPoint)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// DeleteBranch deletes a local branch. force=false uses the safe delete
// (`-d`, refuses on unmerged commits — surfaced as ErrorBranchNotMerged);
// force=true uses `-D`.
func (r *Runner) DeleteBranch(ctx context.Context, dir, name string, force bool) error {
	if err := validateRefArg("branch name", name); err != nil {
		return err
	}
	flag := "-d"
	if force {
		flag = "-D"
	}
	_, err := r.RunAsUser(ctx, dir, "branch", flag, "--", name)
	return err
}

// DeleteRemoteTrackingBranch removes the local remote-tracking ref
// (`git branch -Dr <remote>/<branch>`) without touching the remote server.
// This is a purely local, reversible operation: the next fetch restores the
// ref if the branch still exists on the server. Force semantics (-D) are
// intentional — remote-tracking refs have no unmerged-commit risk since the
// commits remain reachable from the actual remote.
func (r *Runner) DeleteRemoteTrackingBranch(ctx context.Context, dir, remote, branch string) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("branch name", branch); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "branch", "-Dr", "--", remote+"/"+branch)
	return err
}

// DeleteRemoteBranchOnServer deletes the branch on the remote server itself
// (`git push <remote> --delete refs/heads/<branch>`). The fully qualified
// ref keeps the refspec inside the heads namespace regardless of the branch
// name. A successful push also drops the local remote-tracking ref, so the
// branch disappears from the branch tree on both sides at once.
func (r *Runner) DeleteRemoteBranchOnServer(ctx context.Context, dir, remote, branch string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("branch name", branch); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--progress", "--delete", "--", remote, "refs/heads/"+branch)
	return err
}

// RenameBranch renames a local branch (`git branch -m`).
func (r *Runner) RenameBranch(ctx context.Context, dir, oldName, newName string) error {
	if err := validateRefArg("original branch name", oldName); err != nil {
		return err
	}
	if err := validateRefArg("new branch name", newName); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "branch", "-m", "--", oldName, newName)
	return err
}

// Merge merges ref into the current branch (`git merge <ref>`). Conflicts and
// other merge failures surface as a non-zero exit from git, returned as-is.
func (r *Runner) Merge(ctx context.Context, dir, ref string) error {
	if err := validateRefArg("branch name", ref); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "merge", "--", ref)
	return err
}

// AbortMerge aborts an in-progress merge (`git merge --abort`) and returns
// the working tree to the state it was in before the merge began. The
// caller should have verified via DetectRepoState that the repo is in
// fact mid-merge; running this when not merging is harmless (git exits
// non-zero, the error is returned as-is) but the UI should avoid it.
//
// `git merge --abort` only resets tracked files: untracked leftovers the
// merge tool dropped in the worktree (`*_BACKUP_123`, `*_BASE_123`, ...)
// survive the abort as junk — CleanMergetoolLeftovers removes them.
func (r *Runner) AbortMerge(ctx context.Context, dir string) error {
	if _, err := r.RunAsUser(ctx, dir, "merge", "--abort"); err != nil {
		return err
	}
	_, err := r.CleanMergetoolLeftovers(ctx, dir)
	return err
}

// MergeCommitMessage returns the merge message git prepared for the
// in-progress merge (.git/MERGE_MSG), so the commit dialog can prefill
// "Merge branch 'x'" instead of making the user invent one — concluding
// a fully-resolved merge requires a commit even when nothing shows as
// staged (a conflict resolved with --ours is identical to HEAD and thus
// invisible in git status). Returns an empty string when no merge
// message exists (no merge/cherry-pick in progress).
func (r *Runner) MergeCommitMessage(ctx context.Context, dir string) (string, error) {
	// --absolute-git-dir 正确处理 .git 是文件（linked worktree）的情况。
	res, err := r.Run(ctx, dir, "rev-parse", "--absolute-git-dir")
	if err != nil {
		return "", err
	}
	gitDir := strings.TrimSpace(string(res.Stdout))
	if gitDir == "" {
		return "", i18n.New("git.branch.git_dir_missing")
	}
	data, err := os.ReadFile(filepath.Join(gitDir, "MERGE_MSG"))
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", err
	}
	return string(data), nil
}
