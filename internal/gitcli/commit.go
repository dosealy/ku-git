package gitcli

import (
	"context"
	"strings"
)

// Commit creates a commit from the currently staged changes. The message is
// passed via stdin (`git commit -F -`) to avoid shell-quoting/escaping risk
// for arbitrary user text. The trailing rev-parse HEAD is a sanity check to
// surface the new SHA; it is intentionally a plain Run so the Output panel
// records only the user-initiated "commit" invocation.
func (r *Runner) Commit(ctx context.Context, dir, message string) (sha string, err error) {
	if _, err := r.RunAsUserWithStdin(ctx, dir, []byte(message), "commit", "-F", "-"); err != nil {
		return "", err
	}
	res, err := r.Run(ctx, dir, "rev-parse", "HEAD")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(res.Stdout)), nil
}
