package gitcli

import (
	"context"
	"fmt"
	"strings"
)

// Revert creates a new commit that undoes the changes introduced by sha
// (`git revert --no-edit <sha>`). --no-edit accepts the auto-generated
// message so the call stays non-interactive (an editor would hang the
// UI thread waiting on a tty that never comes).
func (r *Runner) Revert(ctx context.Context, dir, sha string) error {
	if err := validateRefArg("commit sha", sha); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "revert", "--no-edit", sha)
	return err
}

// Reset modes: which of HEAD's three trees (commit/index/worktree) the
// reset moves. Kept as plain strings so they pass through the Wails
// binding as-is.
const (
	ResetSoft  = "soft"  // move HEAD only; index and worktree untouched
	ResetMixed = "mixed" // move HEAD + unstage; worktree untouched (default)
	ResetHard  = "hard"  // move HEAD + index + worktree (destructive)
)

// Reset moves the current branch to sha with the given mode
// ("soft" | "mixed" | "hard"). The frontend must confirm with the user
// before calling this — "hard" discards uncommitted changes permanently.
func (r *Runner) Reset(ctx context.Context, dir, sha, mode string) error {
	switch mode {
	case ResetSoft, ResetMixed, ResetHard:
	default:
		return fmt.Errorf("invalid reset mode %q", mode)
	}
	if err := validateRefArg("commit sha", sha); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "reset", "--"+mode, sha, "--")
	return err
}

// CherryPick applies the changes introduced by sha as a new commit on the
// current branch (`git cherry-pick <sha>`). --no-commit is deliberately
// NOT used: the point is a one-shot pick; the caller confirms beforehand.
func (r *Runner) CherryPick(ctx context.Context, dir, sha string) error {
	if err := validateRefArg("commit sha", sha); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "cherry-pick", sha)
	return err
}

// Amend rewrites the last commit: staged changes are folded in and, when
// message is non-empty, the message is replaced. --no-edit keeps the
// existing message when only the content changes.
func (r *Runner) Amend(ctx context.Context, dir, message string) (sha string, err error) {
	args := []string{"commit", "--amend", "--no-edit"}
	if message != "" {
		args = []string{"commit", "--amend", "-F", "-"}
	}
	if message != "" {
		if _, err := r.RunAsUserWithStdin(ctx, dir, []byte(message), args...); err != nil {
			return "", err
		}
	} else {
		if _, err := r.RunAsUser(ctx, dir, args...); err != nil {
			return "", err
		}
	}
	res, err := r.Run(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(res.Stdout)), nil
}

// Rebase replays the current branch's commits onto ref (`git rebase
// <ref>`). Conflicts abort with an error; the frontend surfaces git's
// message and the user can resolve or `rebase --abort` via AbortRebase.
//
// ref is validated to reject option-injection: `git rebase --exec=<cmd>`
// / `-x <cmd>` runs arbitrary commands, so a value beginning with "-" is
// refused outright.
func (r *Runner) Rebase(ctx context.Context, dir, ref string) error {
	if err := validateRefArg("ref", ref); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "rebase", ref)
	return err
}

// AbortRebase cancels an in-progress rebase and returns the branch to the
// pre-rebase state.
func (r *Runner) AbortRebase(ctx context.Context, dir string) error {
	_, err := r.RunAsUser(ctx, dir, "rebase", "--abort")
	return err
}

// ContinueRebase resumes an in-progress rebase after the user resolved
// conflicts and staged the resolutions.
func (r *Runner) ContinueRebase(ctx context.Context, dir string) error {
	_, err := r.RunAsUser(ctx, dir, "rebase", "--continue")
	return err
}
