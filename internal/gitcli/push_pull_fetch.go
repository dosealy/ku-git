package gitcli

import (
	"context"
	"regexp"
	"strconv"
	"strings"

)

// progressPattern matches git's `--progress` lines, e.g.
// "Receiving objects:  45% (450/1000)" or "Compressing objects: 100% (10/10), done."
var progressPattern = regexp.MustCompile(`^([A-Za-z ]+):\s+(\d+)%`)

// ParseProgressLine extracts a phase name and percentage from one line of
// git's --progress stderr output. ok is false for lines that don't match
// (e.g. "remote: Enumerating objects: 5, done." doesn't carry a percentage,
// or summary lines at the end).
func ParseProgressLine(line string) (phase string, percent int, ok bool) {
	m := progressPattern.FindStringSubmatch(strings.TrimPrefix(line, "remote: "))
	if m == nil {
		return "", 0, false
	}
	p, err := strconv.Atoi(m[2])
	if err != nil {
		return "", 0, false
	}
	return strings.TrimSpace(m[1]), p, true
}

// Fetch runs `git fetch --all --progress`, streaming progress lines to
// onLine as they arrive.
func (r *Runner) Fetch(ctx context.Context, dir string, onLine func(string)) error {
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "fetch", "--all", "--progress")
	return err
}

// FetchRemote runs `git fetch <remote> --progress`, refreshing remote-tracking
// branches under the given remote only.
func (r *Runner) FetchRemote(ctx context.Context, dir, remote string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "fetch", "--progress", "--", remote)
	return err
}

// Pull runs `git pull --progress` against the current branch's upstream.
func (r *Runner) Pull(ctx context.Context, dir string, onLine func(string)) error {
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "pull", "--progress")
	return err
}

// PullBranch runs `git pull <remote> <branch> --progress`, fetching the given
// remote branch and merging it into the current branch.
func (r *Runner) PullBranch(ctx context.Context, dir, remote, branch string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("branch name", branch); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "pull", "--progress", "--", remote, branch)
	return err
}

// PullTrackingBranch fast-forwards localBranch to remoteBranch on remote
// (`git fetch <remote> <remoteBranch>:<localBranch> --progress`). Git only
// allows a branch to be updated this way when it is NOT checked out and the
// update is a fast-forward; anything else fails with git's own message, so
// the current branch must use Pull instead.
func (r *Runner) PullTrackingBranch(ctx context.Context, dir, remote, remoteBranch, localBranch string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("remote branch", remoteBranch); err != nil {
		return err
	}
	if err := validateRefArg("branch name", localBranch); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "fetch", "--progress", "--", remote, remoteBranch+":"+localBranch)
	return err
}

// Push runs `git push --progress` for the current branch to its upstream.
func (r *Runner) Push(ctx context.Context, dir string, onLine func(string)) error {
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--progress")
	return err
}

// PushBranch runs `git push <remote> <localBranch> --progress`. Use this
// when the user wants to push a specific local branch (not necessarily
// the current HEAD) to a chosen remote — with no refspec on the right
// side, git pushes to a same-named branch on the remote, creating it
// if it doesn't yet exist. The remote-tracking ref is then also set
// automatically, so a follow-up "git push" without args will work.
//
// `git push <remote> <branch>` is also what the right-click "Push" menu
// item ends up calling for non-HEAD local branches, because a bare
// `git push` would only ever push HEAD's branch.
func (r *Runner) PushBranch(ctx context.Context, dir, remote, localBranch string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("branch name", localBranch); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--progress", "--", remote, localBranch)
	return err
}
