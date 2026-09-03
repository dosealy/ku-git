package gitcli

import (
	"errors"
	"fmt"
	"strings"
)

// ErrorCategory classifies a failed git invocation so the frontend can show
// a targeted message/action instead of a raw stderr dump.
type ErrorCategory string

const (
	ErrorGeneric          ErrorCategory = "generic"
	ErrorNotAGitRepo      ErrorCategory = "not_a_git_repo"
	ErrorAuthFailed       ErrorCategory = "auth_failed"
	ErrorNetwork          ErrorCategory = "network_unreachable"
	ErrorNonFastForward   ErrorCategory = "non_fast_forward"
	ErrorMergeConflict    ErrorCategory = "merge_conflict"
	ErrorCheckoutConflict ErrorCategory = "checkout_conflict"
	ErrorBranchNotMerged  ErrorCategory = "branch_not_merged"
)

// GitError wraps a non-zero git exit with enough context to both display to
// the user and categorize programmatically.
//
// Key is a stable identifier the frontend can pass to its i18n catalog
// (e.g. "git.merge.conflict" → "合并冲突，请先解决冲突后重试"). We don't render
// translations server-side because Wails RPC doesn't carry Accept-Language
// and we'd have to maintain two parallel catalogs (Go + JS) for the same
// strings. Instead, the server emits a code + params and the frontend
// renders the message in the user's chosen language.
//
// Params carries structured data the catalog may interpolate (e.g. for
// non-fast-forward: {"remote": "origin", "branch": "main"} → "当前分支
// 落后于 origin/main，请先拉取"). Keys are documented next to each call
// site.
type GitError struct {
	Command  []string
	ExitCode int
	Stderr   string
	Category ErrorCategory
	// Key is the i18n catalog key the frontend should look up. Empty
	// string means "use the generic category message".
	Key string
	// Params is the i18n interpolation bag. May be nil.
	Params map[string]any
}

func (e *GitError) Error() string {
	return fmt.Sprintf("git %s failed (exit %d, key=%s, cat=%s): %s",
		strings.Join(e.Command, " "), e.ExitCode, e.Key, e.Category, strings.TrimSpace(e.Stderr))
}

// Is reports whether err matches target by category. This lets callers
// do `errors.Is(err, gitcli.ErrorMergeConflict)` without depending on
// the concrete *GitError value.
func (e *GitError) Is(target error) bool {
	var other *GitError
	if errors.As(target, &other) {
		return other.Category == e.Category
	}
	return false
}

func newGitError(args []string, exitCode int, stderr string) *GitError {
	cat := categorize(stderr)
	return &GitError{
		// 不含 "git" 前缀：Error() 自己加。曾经两边都加过一次，
		// 报错就变成了 "git git mergetool ..."。
		Command:  args,
		ExitCode: exitCode,
		Stderr:   stderr,
		Category: cat,
		Key:      defaultKeyForCategory(cat),
		Params:   paramsForStderr(cat, stderr),
	}
}

// defaultKeyForCategory maps a stderr-derived category to the i18n key
// the frontend should consult when no more specific key is available.
// Keys intentionally omit the "git." prefix to keep the catalog
// flatter; the catalog itself groups them under a "git" namespace.
func defaultKeyForCategory(cat ErrorCategory) string {
	switch cat {
	case ErrorNotAGitRepo:
		return "git.error.not_a_repo"
	case ErrorAuthFailed:
		return "git.error.auth_failed"
	case ErrorNetwork:
		return "git.error.network"
	case ErrorNonFastForward:
		return "git.error.non_fast_forward"
	case ErrorMergeConflict:
		return "git.error.merge_conflict"
	case ErrorCheckoutConflict:
		return "git.error.checkout_conflict"
	case ErrorBranchNotMerged:
		return "git.error.branch_not_merged"
	default:
		return "git.error.generic"
	}
}

// paramsForStderr extracts a small, structured bag of context from the
// raw stderr so the frontend can render a richer message than just
// "failed". For example, on "Your local changes to the following files
// would be overwritten by checkout" it pulls out the first file name
// and stuffs it under {"file": "..."}. Missing fields are left out so
// the frontend can substitute sensible defaults.
func paramsForStderr(cat ErrorCategory, stderr string) map[string]any {
	out := map[string]any{}
	lines := strings.Split(stderr, "\n")
	switch cat {
	case ErrorCheckoutConflict:
		// "  src/foo.txt" — first indented non-empty line is the file.
		for _, l := range lines {
			t := strings.TrimSpace(l)
			if t == "" {
				continue
			}
			if strings.HasPrefix(l, "  ") || strings.HasPrefix(l, "\t") {
				out["file"] = t
				return out
			}
		}
	case ErrorNonFastForward:
		// "hint: Updates were rejected because the tip of your current branch is behind\n  remote: origin/main"
		for _, l := range lines {
			if strings.Contains(l, "behind") {
				// Try to find the remote/branch in stderr.
				parts := strings.Fields(stderr)
				for i, p := range parts {
					if p == "behind" && i+1 < len(parts) {
						// Next word may be "its" — skip it.
						idx := i + 1
						if parts[idx] == "its" && idx+1 < len(parts) {
							idx++
						}
						// Last token often contains the ref, e.g. "origin/main."
						ref := strings.TrimRight(parts[idx], ".,")
						if strings.Contains(ref, "/") {
							out["remoteRef"] = ref
						}
					}
				}
				return out
			}
		}
	case ErrorMergeConflict:
		// "CONFLICT (content): Merge conflict in src/foo.txt"
		for _, l := range lines {
			if i := strings.Index(l, "Merge conflict in "); i >= 0 {
				out["file"] = strings.TrimSpace(l[i+len("Merge conflict in "):])
				return out
			}
		}
	}
	return out
}

var categoryPatterns = []struct {
	substr   string
	category ErrorCategory
}{
	{"not a git repository", ErrorNotAGitRepo},
	{"authentication failed", ErrorAuthFailed},
	{"permission denied (publickey)", ErrorAuthFailed},
	{"could not read username", ErrorAuthFailed},
	{"could not read password", ErrorAuthFailed},
	{"could not resolve host", ErrorNetwork},
	{"failed to connect", ErrorNetwork},
	{"connection timed out", ErrorNetwork},
	{"non-fast-forward", ErrorNonFastForward},
	{"updates were rejected", ErrorNonFastForward},
	{"local changes to the following files would be overwritten", ErrorCheckoutConflict},
	{"is not fully merged", ErrorBranchNotMerged},
	{"conflict", ErrorMergeConflict},
	{"automatic merge failed", ErrorMergeConflict},
}

func categorize(stderr string) ErrorCategory {
	lower := strings.ToLower(stderr)
	for _, p := range categoryPatterns {
		if strings.Contains(lower, p.substr) {
			return p.category
		}
	}
	return ErrorGeneric
}
