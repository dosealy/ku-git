package gitcli

import "context"

// Stage adds paths to the index (`git add`). Empty paths stages everything
// in the repo (`git add -A`), backing the StagePanel's "全部暂存" button.
func (r *Runner) Stage(ctx context.Context, dir string, paths []string) error {
	args := []string{"add"}
	if len(paths) == 0 {
		args = append(args, "-A")
	} else {
		args = append(args, "--")
		args = append(args, paths...)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// Unstage removes paths from the index without touching the working tree
// (`git restore --staged`). Empty paths unstages everything.
func (r *Runner) Unstage(ctx context.Context, dir string, paths []string) error {
	args := []string{"restore", "--staged"}
	if len(paths) == 0 {
		args = append(args, ".")
	} else {
		args = append(args, "--")
		args = append(args, paths...)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// DiscardChanges reverts tracked paths' working-tree contents back to the
// index (`git restore`), discarding unstaged modifications. Does not apply
// to untracked files — see CleanUntracked.
func (r *Runner) DiscardChanges(ctx context.Context, dir string, paths []string) error {
	args := append([]string{"restore", "--"}, paths...)
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// CleanUntracked deletes untracked files from the working tree (`git clean -f`).
func (r *Runner) CleanUntracked(ctx context.Context, dir string, paths []string) error {
	args := append([]string{"clean", "-f", "--"}, paths...)
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}
