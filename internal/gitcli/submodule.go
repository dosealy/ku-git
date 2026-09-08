package gitcli

import (
	"context"
	"path/filepath"
)

// UpdateSubmodules checks out the commits the superproject records for
// its submodules (`git submodule update`), initializing any that are not
// initialized yet (--init) and descending into nested submodules
// (--recursive). subPaths limits the operation to those superproject-
// relative paths; empty means every declared submodule. The "--" keeps
// path arguments from being parsed as options.
func (r *Runner) UpdateSubmodules(ctx context.Context, dir string, subPaths []string) error {
	args := []string{"submodule", "update", "--init", "--recursive"}
	if len(subPaths) > 0 {
		args = append(args, "--")
		args = append(args, subPaths...)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// AddSubmodule registers url as a new submodule at subPath
// (`git submodule add`). An empty subPath lets git derive the directory
// name from the URL. Network access happens inside git, so callers wrap
// this in withAuthRetry.
func (r *Runner) AddSubmodule(ctx context.Context, dir, url, subPath string) error {
	if err := validateRemoteURL(url); err != nil {
		return err
	}
	args := []string{"submodule", "add", "--", url}
	if subPath != "" {
		p := filepath.ToSlash(subPath)
		if err := validateRefArg("检出路径", p); err != nil {
			return err
		}
		args = append(args, p)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}
