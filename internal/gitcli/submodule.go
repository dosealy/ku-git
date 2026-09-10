package gitcli

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"kugit/internal/i18n"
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
		if err := validateRefArg("checkout path", p); err != nil {
			return err
		}
		args = append(args, p)
	}
	_, err := r.RunAsUser(ctx, dir, args...)
	return err
}

// declaredSubmodules lists the paths declared in .gitmodules (empty when
// the superproject declares none).
func (r *Runner) declaredSubmodules(ctx context.Context, dir string) []string {
	res, err := r.Run(ctx, dir, "config", "-f", ".gitmodules", "--get-regexp", `^submodule\..*\.path$`)
	if err != nil {
		return nil
	}
	var paths []string
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		// 形如 "submodule.<name>.path <value>"，取第一个空格后的整段值（可能含空格）。
		if _, val, ok := strings.Cut(strings.TrimRight(line, "\r\n"), " "); ok && val != "" {
			paths = append(paths, val)
		}
	}
	return paths
}

// gitlinkAt returns the commit sha headRef records for path when it is a
// gitlink (mode 160000), "" otherwise (deleted, or replaced by a plain
// directory). ls-tree field parsing is unaffected by core.quotepath, so
// paths containing non-ASCII characters are handled correctly.
func (r *Runner) gitlinkAt(ctx context.Context, dir, headRef, path string) string {
	res, err := r.Run(ctx, dir, "ls-tree", headRef, "--", path)
	if err != nil {
		return ""
	}
	// 形如 "160000 commit 2f0e1d3...\tlibs/foo"
	fields := strings.Fields(strings.TrimSpace(string(res.Stdout)))
	if len(fields) >= 3 && fields[0] == "160000" && fields[1] == "commit" {
		return fields[2]
	}
	return ""
}

// changedGitlinks returns the declared submodule paths whose gitlink sha
// differs between headRef and baseRef. A gitlink only present in headRef
// (newly added submodule) counts as changed too; deletions are ignored
// since they leave nothing to push. An empty baseRef treats every gitlink
// recorded in headRef as changed.
func (r *Runner) changedGitlinks(ctx context.Context, dir, headRef, baseRef string) []string {
	var changed []string
	for _, p := range r.declaredSubmodules(ctx, dir) {
		head := r.gitlinkAt(ctx, dir, headRef, p)
		if head == "" {
			continue
		}
		if baseRef == "" || r.gitlinkAt(ctx, dir, baseRef, p) != head {
			changed = append(changed, p)
		}
	}
	return changed
}

// gitlinkOnRemote reports whether sha is already reachable from any ref
// of the submodule repository at subDir's "origin" remote. The returned
// error means the check itself could not be completed (submodule not
// initialized, object missing locally, or the network round-trip failed);
// callers may ignore it and attempt the push anyway. ls-remote goes
// through RunAsUser (not Run) so a credential failure fires the OnCommand
// hook that opens the auth prompt.
func (r *Runner) gitlinkOnRemote(ctx context.Context, subDir, sha string) (bool, error) {
	if _, err := r.Run(ctx, subDir, "rev-parse", "--git-dir"); err != nil {
		return false, err // 子模块未初始化或本身不是仓库
	}
	if _, err := r.Run(ctx, subDir, "cat-file", "-e", sha+"^{commit}"); err != nil {
		return false, err // 父仓库记录的提交在本地根本不存在
	}
	// 快路径：本地远端跟踪分支已包含该提交，无需访问网络。
	if res, err := r.Run(ctx, subDir, "branch", "-r", "--contains", sha); err == nil && strings.TrimSpace(string(res.Stdout)) != "" {
		return true, nil
	}
	// 本地跟踪引用可能过期，否定答案再到远端确认：列出 origin 的全部引用，
	// 在本地做祖先判断（对象在本地一定存在）。
	ls, err := r.RunAsUser(ctx, subDir, "ls-remote", "origin")
	if err != nil {
		return false, err
	}
	for _, line := range strings.Split(string(ls.Stdout), "\n") {
		remoteSha, _, ok := strings.Cut(strings.TrimSpace(line), "\t")
		if !ok {
			continue
		}
		// ls-remote 列出的是附注标签的标签对象，需要剥壳到提交再判断。
		if _, err := r.Run(ctx, subDir, "merge-base", "--is-ancestor", sha, remoteSha+"^{commit}"); err == nil {
			return true, nil
		}
	}
	return false, nil
}

// currentBranch returns the checked-out branch name, "" when HEAD is
// detached or unreadable.
func (r *Runner) currentBranch(ctx context.Context, dir string) string {
	res, err := r.Run(ctx, dir, "symbolic-ref", "--short", "-q", "HEAD")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(res.Stdout))
}

// branchContaining returns the first local branch containing sha, "" when
// no local branch does. for-each-ref (instead of `git branch --contains`)
// is used so the "(HEAD detached from ...)" pseudo entry git branch shows
// for a detached HEAD can never leak in as a branch name.
func (r *Runner) branchContaining(ctx context.Context, dir, sha string) string {
	res, err := r.Run(ctx, dir, "for-each-ref", "--contains", sha, "--format=%(refname:short)", "refs/heads")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line
		}
	}
	return ""
}

// pushTarget resolves where branch should be pushed: its configured
// upstream (branch.<name>.remote plus branch.<name>.merge) when present,
// origin with the same branch name otherwise.
func (r *Runner) pushTarget(ctx context.Context, dir, branch string) (string, string) {
	res, err := r.Run(ctx, dir, "config", "--get", "branch."+branch+".remote")
	if err != nil {
		return "origin", branch
	}
	remote := strings.TrimSpace(string(res.Stdout))
	if remote == "" {
		return "origin", branch
	}
	res, err = r.Run(ctx, dir, "config", "--get", "branch."+branch+".merge")
	if err != nil {
		return remote, branch
	}
	merge := strings.TrimPrefix(strings.TrimSpace(string(res.Stdout)), "refs/heads/")
	if merge == "" {
		return remote, branch
	}
	return remote, merge
}

// pushSubmoduleBranch pushes the branch containing sha to the submodule's
// own remote with streaming progress. It prefers the currently checked-out
// branch and falls back to any local branch containing the commit; a
// commit reachable from no local branch (detached HEAD work) is an error.
func (r *Runner) pushSubmoduleBranch(ctx context.Context, subDir, sha string, onLine func(string)) error {
	branch := r.currentBranch(ctx, subDir)
	if branch == "" {
		// 分离头指针下没有当前分支，退而求其次找包含该提交的本地分支。
		branch = r.branchContaining(ctx, subDir, sha)
	}
	if branch == "" {
		return i18n.Newf("git.submodule.push_detached", errors.New(sha[:7]), "")
	}
	remote, remoteBranch := r.pushTarget(ctx, subDir, branch)
	// 显式 refspec 推送，不依赖 push.default；进度原样透传给 onLine。
	_, err := r.RunAsUserWithProgress(ctx, subDir, onLine, "push", "--progress", "--", remote, branch+":"+remoteBranch)
	return err
}

// PushSubmodulesOnDemand implements git's --recurse-submodules=on-demand
// behaviour for a superproject push: for every declared submodule whose
// gitlink changes between baseRef and headRef, it makes sure the recorded
// commit is reachable on the submodule's own remote, pushing the
// containing branch there first when it is not. Uninitialized submodules,
// submodules whose recorded commit is missing locally, and submodules
// already pushed are skipped. baseRef may be empty to treat every gitlink
// recorded in headRef as a candidate (reachability is still verified per
// submodule). onLine receives the submodule pushes' git progress lines
// and may be nil.
func (r *Runner) PushSubmodulesOnDemand(ctx context.Context, dir, headRef, baseRef string, onLine func(string)) error {
	if onLine == nil {
		onLine = func(string) {}
	}
	for _, p := range r.changedGitlinks(ctx, dir, headRef, baseRef) {
		sha := r.gitlinkAt(ctx, dir, headRef, p)
		if sha == "" {
			continue
		}
		subDir := filepath.Join(dir, filepath.FromSlash(p))
		// 未初始化、或记录的提交本地不存在的子模块无从推送，跳过交给用户处理。
		if _, err := r.Run(ctx, subDir, "rev-parse", "--git-dir"); err != nil {
			continue
		}
		if _, err := r.Run(ctx, subDir, "cat-file", "-e", sha+"^{commit}"); err != nil {
			continue
		}
		// 校验本身失败（含网络原因）不拦路，直接尝试推送——推送会走完整的认证流程。
		if pushed, err := r.gitlinkOnRemote(ctx, subDir, sha); err == nil && pushed {
			continue
		}
		onLine("[submodule " + p + "] auto-pushing...")
		if err := r.pushSubmoduleBranch(ctx, subDir, sha, onLine); err != nil {
			return i18n.Newf("git.submodule.autopush_failed", fmt.Errorf("%s: %w", p, err), "")
		}
	}
	return nil
}
