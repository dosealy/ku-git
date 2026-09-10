package gitcli

import (
	"errors"
	"regexp"
	"strings"

	"kugit/internal/i18n"
)

// This file centralises input validation for values that reach `git` as
// positional arguments. Two classes of attack it defends against:
//
//  1. Option injection — a value like "--upload-pack=<cmd>" or
//     "--exec=<cmd>" slipped in where git expects a ref/branch/remote.
//     Several git subcommands (notably `rebase`, `push`, `clone`) have
//     options that run arbitrary commands. We reject any value that
//     begins with "-"; callers that legitimately need such values don't
//     route them through here.
//
//  2. Remote-helper transport abuse — `git clone ext::sh -c <cmd>` (and
//     fd::, and friends) execute a command as a "transport". git enables
//     these by default for user-initiated clones. validateRemoteURL only
//     admits real network/local URL forms, and sanitizedEnv additionally
//     sets GIT_ALLOW_PROTOCOL to an allowlist so even nested/submodule
//     fetches can't reach them.
//
// These are defence in depth: the frontend also constrains what a user
// can type, but the service layer must not trust that.

// validateRefArg checks a value that will be passed to git as a ref,
// branch, tag, remote or pathspec positional argument. kind is a
// user-facing noun used in the error message (e.g. "分支名", "标签名").
func validateRefArg(kind, v string) error {
	if v == "" {
		return i18n.Newf("git.validate.ref_empty", errors.New(kind), "")
	}
	if strings.HasPrefix(v, "-") {
		return i18n.Newf("git.validate.ref_option", errors.New(kind), "")
	}
	if strings.ContainsAny(v, "\x00\n\r") {
		return i18n.Newf("git.validate.ref_chars", errors.New(kind), "")
	}
	return nil
}

// validateOptionalRefArg is validateRefArg but treats "" as valid (the
// caller substitutes a default such as HEAD).
func validateOptionalRefArg(kind, v string) error {
	if v == "" {
		return nil
	}
	return validateRefArg(kind, v)
}

var (
	// winAbsPathRE matches a Windows drive-letter path (C:\repo, D:/x).
	winAbsPathRE = regexp.MustCompile(`^[A-Za-z]:[\\/]`)
	// scpLikeRE matches the scp-style git URL "[user@]host:path" — a
	// single host token (no slash, no "::") before the first colon.
	scpLikeRE = regexp.MustCompile(`^[A-Za-z0-9_.+-]+(@[A-Za-z0-9_.:-]+)?:[^:].*$`)
)

// allowedURLSchemes is the set of transport schemes the clone wizard and
// remote editor accept. Deliberately excludes remote-helper transports
// (ext, fd) and anything exotic.
var allowedURLSchemes = map[string]bool{
	"http":  true,
	"https": true,
	"ssh":   true,
	"git":   true,
	"ftp":   true,
	"ftps":  true,
}

// validateRemoteURL checks a repository URL supplied by the user (clone
// target, `git remote add` URL). It admits ordinary network URLs, scp-like
// SSH URLs and local filesystem paths, and rejects git's remote-helper
// "transport::address" syntax (ext::, fd::, …) which is a documented
// command-execution vector.
func validateRemoteURL(u string) error {
	u = strings.TrimSpace(u)
	if u == "" {
		return i18n.New("git.validate.url_empty")
	}
	if strings.HasPrefix(u, "-") {
		return i18n.New("git.validate.url_option")
	}
	if strings.ContainsAny(u, "\x00\n\r\t") {
		return i18n.New("git.validate.url_chars")
	}
	if i := strings.Index(u, "://"); i > 0 {
		scheme := strings.ToLower(u[:i])
		if !allowedURLSchemes[scheme] {
			return i18n.Newf("git.validate.url_scheme", errors.New(scheme), "")
		}
		return nil
	}
	// No "://": the only safe non-URL forms are local paths and scp-like
	// SSH shorthand. "transport::address" has "::" and no "://" — reject.
	if strings.Contains(u, "::") {
		return i18n.New("git.validate.url_transport")
	}
	if winAbsPathRE.MatchString(u) || strings.HasPrefix(u, "/") || strings.HasPrefix(u, `\\`) {
		return nil // absolute local path / UNC
	}
	if scpLikeRE.MatchString(u) {
		return nil // [user@]host:path
	}
	if !strings.Contains(u, ":") {
		return nil // bare relative path, no scheme ambiguity
	}
	return i18n.Newf("git.validate.url_format", errors.New(u), "")
}
