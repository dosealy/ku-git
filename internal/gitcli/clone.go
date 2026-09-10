package gitcli

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"kugit/internal/i18n"
)

// Clone runs `git clone --progress <url> <parentDir>/<name>` with the
// wizard's options, streaming progress lines to onLine as they arrive.
//
// Important git semantics: the <dir> argument of `git clone` is the
// destination directory *itself*, not a container - git never appends the
// URL-derived name to an explicit path (that only happens when no <dir>
// is given at all). Passing parentDir directly would clone into the
// parent (or fail on a non-empty one), so we always resolve a concrete
// name first:
//   - name != "" -> parentDir/name (the user typed a name).
//   - name == "" -> derived from the URL (DeriveCloneName), matching the
//     frontend preview. Unparseable URLs error here instead of silently
//     cloning somewhere unexpected.
//
// branch != "" adds `--branch <branch> --single-branch` (clone only that
// branch); depth > 0 adds `--depth N` (shallow clone).
func (r *Runner) Clone(ctx context.Context, parentDir, url, name, branch string, depth int, recursive bool, onLine func(string)) error {
	if err := validateRemoteURL(url); err != nil {
		return err
	}
	if branch != "" {
		if err := validateRefArg("branch name", branch); err != nil {
			return err
		}
	}
	if depth < 0 {
		return i18n.New("git.clone.depth_negative")
	}
	if name == "" {
		name = DeriveCloneName(url)
	}
	if name == "" {
		return i18n.New("git.clone.name_derive_failed")
	}
	// The field is a folder *name*, not a path: separators or dot-dots
	// would silently escape the chosen parent directory.
	if strings.ContainsAny(name, `/\`) || name == "." || name == ".." {
		return i18n.New("git.clone.name_invalid")
	}
	args := []string{"clone", "--progress"}
	if recursive {
		args = append(args, "--recurse-submodules")
	}
	if branch != "" {
		args = append(args, "--branch", branch, "--single-branch")
	}
	if depth > 0 {
		args = append(args, "--depth", fmt.Sprintf("%d", depth))
	}
	// "--" stops option parsing: even if a "-"-leading URL somehow got
	// past validateRemoteURL, git treats it as the repository, not a flag.
	args = append(args, "--", url, filepath.Join(parentDir, name))
	_, err := r.RunAsUserWithProgress(ctx, "", onLine, args...)
	return err
}

// ListRemoteBranches contacts url *without* cloning and reports the
// branches it would receive: branches are all refs/heads names and
// defaultBranch is the remote's HEAD target (marked "默认" by the UI).
//
// This is what the clone wizard's step 2 shows. It uses two short
// ls-remote invocations:
//
//	git ls-remote --symref <url> HEAD   -> "ref: refs/heads/main	HEAD"
//	git ls-remote --heads <url>         -> "<sha>	refs/heads/<name>"
//
// --heads alone would suffice for the list, but the default branch needs
// the symref line, and fetching *all* refs to get one HEAD line would
// download tens of thousands of tag refs on large repos. The runner env
// already sets GIT_TERMINAL_PROMPT=0, so an unreachable or
// authentication-required URL fails fast instead of hanging the wizard
// on an invisible prompt.
func (r *Runner) ListRemoteBranches(ctx context.Context, url string) (branches []string, defaultBranch string, err error) {
	if err := validateRemoteURL(url); err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	head, err := r.RunAsUser(ctx, "", "ls-remote", "--symref", "--", url, "HEAD")
	if err != nil {
		return nil, "", err
	}
	for _, line := range strings.Split(string(head.Stdout), "\n") {
		// Line format: "ref: refs/heads/main\tHEAD" (tab-separated).
		if ref, ok := strings.CutPrefix(strings.TrimSpace(line), "ref: "); ok {
			if name, ok2 := strings.CutPrefix(strings.TrimSpace(ref), "refs/heads/"); ok2 {
				defaultBranch = name
				break
			}
		}
	}

	res, err := r.RunAsUser(ctx, "", "ls-remote", "--heads", "--", url)
	if err != nil {
		// The HEAD query succeeded but --heads failed (or vice versa on a
		// flaky connection): still surface what we have rather than failing
		// the whole step - the wizard can offer the default branch.
		if defaultBranch != "" {
			return []string{defaultBranch}, defaultBranch, nil
		}
		return nil, "", err
	}
	seen := map[string]bool{}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		// Line format: "<sha>\trefs/heads/<name>" (tab-separated).
		shaAndRef := strings.SplitN(strings.TrimSpace(line), "\t", 2)
		if len(shaAndRef) != 2 {
			continue
		}
		name, ok := strings.CutPrefix(strings.TrimSpace(shaAndRef[1]), "refs/heads/")
		if !ok || name == "" || seen[name] {
			continue
		}
		seen[name] = true
		branches = append(branches, name)
	}
	return branches, defaultBranch, nil
}

// DeriveCloneName guesses the directory name git would create when
// cloning url, e.g. "https://host/user/kugit.git" -> "kugit".
// Trailing slashes are ignored and .git is stripped; an unparseable URL
// yields "" (the caller shows a plain text hint instead of a wrong guess).
func DeriveCloneName(url string) string {
	trimmed := strings.TrimSpace(url)
	trimmed = strings.TrimRight(trimmed, "/")
	if trimmed == "" {
		return ""
	}
	name := filepath.Base(trimmed)
	// Windows-style separator safety: also trim after any backslash.
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	name = strings.TrimSuffix(name, ".git")
	return name
}
