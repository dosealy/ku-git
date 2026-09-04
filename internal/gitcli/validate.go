package gitcli

import (
	"fmt"
	"regexp"
	"strings"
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
		return fmt.Errorf("%s不能为空", kind)
	}
	if strings.HasPrefix(v, "-") {
		return fmt.Errorf("%s不能以 '-' 开头", kind)
	}
	if strings.ContainsAny(v, "\x00\n\r") {
		return fmt.Errorf("%s包含非法控制字符", kind)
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
		return fmt.Errorf("仓库地址不能为空")
	}
	if strings.HasPrefix(u, "-") {
		return fmt.Errorf("仓库地址不能以 '-' 开头")
	}
	if strings.ContainsAny(u, "\x00\n\r\t") {
		return fmt.Errorf("仓库地址包含非法控制字符")
	}
	if i := strings.Index(u, "://"); i > 0 {
		scheme := strings.ToLower(u[:i])
		if !allowedURLSchemes[scheme] {
			return fmt.Errorf("不支持的地址协议 %q（仅支持 http/https/ssh/git/ftp）", scheme)
		}
		return nil
	}
	// No "://": the only safe non-URL forms are local paths and scp-like
	// SSH shorthand. "transport::address" has "::" and no "://" — reject.
	if strings.Contains(u, "::") {
		return fmt.Errorf("不支持的远程助手传输语法（ext::/fd:: 等）")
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
	return fmt.Errorf("无法识别的仓库地址格式：%s", u)
}
