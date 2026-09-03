// Package i18n is the backend's i18n machinery. The server is bilingual
// (zh-CN default, en-US) and the catalog is intentionally tiny — most
// user-facing messages are produced by GitError (which carries an i18n
// key the frontend catalog consumes directly) or by the frontend itself
// (the entire UI lives in TypeScript). This package only owns:
//
//  1. The CodedError type for service-layer business errors that aren't
//     a wrapped git invocation — e.g. "no repository is open" or
//     "another clone is already running".
//  2. A small catalog of those business keys so the server can log a
//     human-readable English fallback when language detection fails.
//  3. A helper for the accept-language negotiation if a future call
//     site needs to render a string server-side (currently unused; kept
//     here so adding one is a 2-line change rather than a design
//     decision every time).
//
// We deliberately do NOT translate every log line, every stderr echo,
// or every panic message. Logs and stderr dumps are developer-facing;
// they're already in English. The CodedError path is for end-user
// messages that bubble back through Wails to a toast or dialog.
package i18n

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Code is a stable, dot-namespaced identifier for a translatable string.
// The frontend catalog MUST have a matching key; if it doesn't, the user
// sees the code itself (e.g. "service.clone.busy") which is ugly enough
// to notice and short enough to grep for.
//
// Naming convention: <layer>.<domain>.<thing>
//   - service.clone.busy      (orchestration layer)
//   - service.commit.empty    (no staged changes to commit)
//   - service.repo.not_open   (no repo is open yet)
//   - service.license.invalid (license file malformed)
type Code string

// CodedError is the canonical way to surface a translatable business
// error from a service method. It carries a Code the frontend catalogs
// can resolve, plus an optional Params bag for interpolation (e.g.
// {"count": 3, "name": "feature-branch"} → "Stashed 3 files on
// feature-branch"). The original underlying error is preserved in
// Cause and accessible via errors.Unwrap.
type CodedError struct {
	Code   Code
	Params map[string]any
	Cause  error
}

// Error returns the Code as a string so logs (which are developer-
// facing) are stable and greppable across languages. End-user display
// uses Frontend() (or equivalent helper) in TypeScript.
func (e *CodedError) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %v", e.Code, e.Cause)
	}
	return string(e.Code)
}

// Unwrap exposes the underlying error to errors.Is / errors.As. This
// keeps the wrapped git error (e.g. *gitcli.GitError) inspectable
// alongside the i18n envelope.
func (e *CodedError) Unwrap() error { return e.Cause }

// New constructs a CodedError with no cause and no params. Most call
// sites will use Newf/WithCause below; New is here for the simple case.
func New(code Code) *CodedError {
	return &CodedError{Code: code}
}

// WithCause attaches an underlying error. Useful when wrapping a
// *gitcli.GitError so the category is still available downstream but
// the user-facing message is the business-level code.
func (e *CodedError) WithCause(err error) *CodedError {
	e.Cause = err
	return e
}

// WithParam sets a single interpolation value. Chainable.
func (e *CodedError) WithParam(key string, val any) *CodedError {
	if e.Params == nil {
		e.Params = map[string]any{}
	}
	e.Params[key] = val
	return e
}

// WithParams replaces the whole params bag. Convenient for callers
// that already collected the values.
func (e *CodedError) WithParams(p map[string]any) *CodedError {
	e.Params = p
	return e
}

// Newf is a shorthand for the very common "error with one string
// parameter" case. The format string is ignored unless the catalog
// lookup fails — it's purely a developer-friendly hint in the log.
func Newf(code Code, cause error, hint string, args ...any) *CodedError {
	e := &CodedError{Code: code, Cause: cause}
	if hint != "" {
		e.Params = map[string]any{"_hint": fmt.Sprintf(hint, args...)}
	}
	return e
}

// AsCoded unwraps to *CodedError. Returns nil if err is nil or not a
// CodedError. Use this in tests and in the Wails bridge when you need
// the structured fields.
func AsCoded(err error) *CodedError {
	var c *CodedError
	if errors.As(err, &c) {
		return c
	}
	return nil
}

// -----------------------------------------------------------------------------
// Catalog (server-side fallback). The frontend is the source of truth
// for end-user messages; this map is for (1) the small handful of
// server-side string renders we still do (welcome banner, etc.) and
// (2) the developer-facing log fallback when a code is missing from
// the frontend catalog. Add a key here whenever you add a Code in
// service code.
// -----------------------------------------------------------------------------

// Supported lists the locale codes we publish catalogs for. Order is
// significant only for Resolve's tie-breaking: earlier entries win
// when Accept-Language declares multiple equally-weighted matches.
var Supported = []string{"zh-CN", "en-US"}

// Catalog is a map from locale to map from code to message. We use a
// map (not a structured Catalog type) to mirror the frontend's i18next
// JSON shape and to keep adding a new locale a 1-line change.
type Catalog map[string]map[Code]string

// Fallback is the canonical English copy. Other locales inherit any
// keys they omit by looking it up here, so adding a new key only
// requires updating Fallback plus the locales that want a different
// translation.
var Fallback = Catalog{
	"en-US": {
		"service.clone.busy":          "A clone is already running. Wait for it to finish or cancel it before starting a new one.",
		"service.commit.empty":        "No changes are staged for commit. Stage at least one file first.",
		"service.commit.message_empty": "Commit message is empty. Type a message and try again.",
		"service.repo.not_open":       "No repository is open. Open or clone one first.",
		"service.repo.already_open":   "A repository is already open. Close it before opening a new one.",
		"service.repo.invalid":        "The selected path is not a valid git repository.",
		"service.license.invalid":     "The license file is invalid or has been tampered with.",
		"service.license.expired":     "Your license has expired. Please renew to continue using fast-git.",
		"service.push.no_upstream":    "The current branch has no upstream. Set one with `git push -u <remote> <branch>` first.",
		"service.pull.uncommitted":    "Uncommitted changes would be overwritten by the pull. Commit or stash them first.",
		"service.stash.created":       "Stashed {count} files.",
		"service.stash.applied":       "Applied stash@{0}: {name}.",
		"service.stash.empty":         "No stash entries to apply.",
		"service.worktree.exists":     "A worktree at that path already exists. Remove it or pick another branch.",
		"service.credential.cancelled": "Authentication was cancelled.",
		"service.update.check_failed":  "Could not reach the update server. Check your network and try again later.",
		// Test-only entry; not surfaced in production but kept here so
		// the deterministic-order test has a target to substitute into.
		"service.test.two_params":     "test {a} {b}",
	},
	"zh-CN": {
		"service.clone.busy":          "已有克隆任务在进行中，请等待完成或先取消再开始新任务。",
		"service.commit.empty":        "没有已暂存的变更，无法提交。请先暂存至少一个文件。",
		"service.commit.message_empty": "提交信息不能为空，请填写后重试。",
		"service.repo.not_open":       "尚未打开任何仓库，请先打开或克隆一个。",
		"service.repo.already_open":   "已有一个打开的仓库，请先关闭再打开新的。",
		"service.repo.invalid":        "所选路径不是一个有效的 Git 仓库。",
		"service.license.invalid":     "授权文件无效或已被篡改。",
		"service.license.expired":     "授权已过期，请续费后继续使用 fast-git。",
		"service.push.no_upstream":    "当前分支没有上游，请先用 `git push -u <remote> <branch>` 设置。",
		"service.pull.uncommitted":    "当前有未提交的变更会被覆盖，请先提交或暂存。",
		"service.stash.created":       "已暂存 {count} 个文件。",
		"service.stash.applied":       "已应用 stash@{0}：{name}。",
		"service.stash.empty":         "暂存列表为空，没有可应用的内容。",
		"service.worktree.exists":     "该路径下已存在 worktree，请删除或选择其他分支。",
		"service.credential.cancelled": "已取消身份验证。",
		"service.update.check_failed":  "无法连接更新服务器，请检查网络后重试。",
	},
}

// Render looks up a code in the requested locale, falling back to
// the English catalog on miss, then to the Code itself in brackets
// (which is intentionally ugly so the gap is visible). Params are
// substituted using {name} placeholders — keeping the format simple
// so both Go and the frontend can render without depending on a
// template engine.
//
// This is the server-side fallback; the frontend is expected to
// render the user-facing message via its own catalog (using e.Code
// + e.Params it received over the Wails bridge). The server uses
// Render for log lines and the rare cases where it has to emit a
// user-facing string itself.
func Render(locale string, code Code, params map[string]any) string {
	msg, ok := Fallback[locale][code]
	if !ok {
		msg = Fallback["en-US"][code]
	}
	if msg == "" {
		return "[" + string(code) + "]"
	}
	return substitute(msg, params)
}

// RenderCoded is a convenience wrapper for *CodedError. Returns the
// Code in brackets if err is not a *CodedError.
func RenderCoded(locale string, err error) string {
	if c := AsCoded(err); c != nil {
		return Render(locale, c.Code, c.Params)
	}
	if err == nil {
		return ""
	}
	return err.Error()
}

func substitute(template string, params map[string]any) string {
	if len(params) == 0 {
		return template
	}
	// Two passes: collect all (name, value) pairs, then replace in
	// deterministic order so repeated params render consistently
	// (useful for tests and for cross-locale diff checking).
	type kv struct {
		k string
		v string
	}
	pairs := make([]kv, 0, len(params))
	for k, v := range params {
		if k == "_hint" {
			continue
		}
		pairs = append(pairs, kv{k, fmt.Sprintf("%v", v)})
	}
	sort.Slice(pairs, func(i, j int) bool { return pairs[i].k < pairs[j].k })
	out := template
	for _, p := range pairs {
		out = strings.ReplaceAll(out, "{"+p.k+"}", p.v)
	}
	return out
}

// -----------------------------------------------------------------------------
// Accept-Language negotiation. Mirrors the server portal's pickLangFromHeader
// but is a method-free function so service-layer code can call it without
// coupling to HTTP. Returns the first locale from Supported that matches
// the header, or "zh-CN" if the header is empty.
// -----------------------------------------------------------------------------

func Resolve(accept string) string {
	if strings.TrimSpace(accept) == "" {
		return "zh-CN"
	}
	type cand struct {
		tag  string
		qual float64
	}
	var cands []cand
	for _, part := range strings.Split(accept, ",") {
		tag, q := strings.TrimSpace(part), 1.0
		if i := strings.Index(part, ";q="); i >= 0 {
			tag = strings.TrimSpace(part[:i])
			if f, err := strconv.ParseFloat(part[i+3:], 64); err == nil {
				q = f
			}
		}
		if tag == "" || tag == "*" {
			continue
		}
		cands = append(cands, cand{tag, q})
	}
	best, bestScore := "zh-CN", -1.0
	for _, c := range cands {
		for _, sup := range Supported {
			var s float64
			switch {
			case strings.EqualFold(c.tag, sup):
				s = 1.0
			case strings.EqualFold(strings.SplitN(c.tag, "-", 2)[0], strings.SplitN(sup, "-", 2)[0]):
				s = 0.5
			}
			if score := s * c.qual; score > bestScore {
				bestScore, best = score, sup
			}
		}
	}
	return best
}
