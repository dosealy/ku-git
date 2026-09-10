// formatError turns whatever the Wails bridge hands us into a
// localised, user-presentable string.
//
// The bridge calls across to Go and either returns a value or throws.
// On a thrown error, the runtime wraps it as a plain JS Error with
// `message` set to the Go-side error's .Error() output. For our
// *CodedError that output IS the i18n Code (see
// internal/i18n.CodedError.Error); for a *GitError it is
// "git <args> failed (exit N, key=<code>, cat=<category>): <stderr>".
// So our job here is to:
//
//   1. Extract the code — either the whole message (CodedError) or
//      the embedded key=<code> (GitError).
//   2. Look it up in the translation namespace of the i18n catalog
//      (gitErrors are merged there at init time).
//   3. If found, interpolate Params and return. stderr values are
//      git's raw output and are interpolated verbatim.
//   4. If not, return the raw message so we don't lose information
//      (e.g. a stray stderr dump from a future code path).
//
// We also accept plain string error codes for backward-compatibility
// with earlier API surfaces that didn't go through CodedError.

import i18n from './index'

// We import i18next directly (not through react-i18next) because
// formatError is a plain helper that may be called from non-component
// code (error boundaries, global handlers, zustand stores) where the
// React hook isn't in scope. i18next.t() is the same function the
// useTranslation hook wraps.

type ErrorLike = {
  code?: string
  key?: string
  category?: string
  message?: string
  params?: Record<string, any>
  stderr?: string
  file?: string
  remoteRef?: string
  count?: number
  name?: string
}

// gitKey pulls the i18n key out of whatever shape the Wails error
// arrived in. We support both our new CodedError (Go .Error() returns
// the Code) and the legacy GitError (whose .Error() embeds the key in
// parentheses). The key is the most specific identifier we have, so
// we trust it first.
const DOTTED_CODE_RE = /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/i
// Matches the `key=<dotted.code>` slot inside a GitError message:
// "git push failed (exit 128, key=git.error.generic, cat=generic): ..."
const KEY_IN_MESSAGE_RE = /\bkey=([a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+)/i

export function pickErrorKey(err: unknown): string | undefined {
  if (!err) return undefined
  if (typeof err === 'string') {
    // Strings may be either a Code ("service.clone.busy") or a free-
    // form stderr; only treat as code if it looks dot-namespaced.
    return DOTTED_CODE_RE.test(err) ? err : undefined
  }
  if (typeof err === 'object') {
    const e = err as ErrorLike
    if (e.code) return e.code
    if (e.key) return e.key
    if (e.message) {
      // *GitError over the Wails bridge arrives as a plain Error whose
      // message embeds the key: "... failed (exit 128, key=..., cat=...): ..."
      const embedded = e.message.match(KEY_IN_MESSAGE_RE)
      if (embedded) return embedded[1]
      // *CodedError arrives with the code as the whole message
      // (optionally ": <cause>" appended) — take the first token.
      const m = e.message.trim().split(/[\s:(]/)[0]
      if (DOTTED_CODE_RE.test(m)) return m
    }
  }
  return undefined
}

// formatError is the canonical "how do I show this error to the user"
// function. Use this everywhere — toasts, banners, dialogs.
//
// Pass-through: if we can't recognise the error shape, return its
// .message (or String(err)) so the user at least sees *something*
// useful.
export function formatError(err: unknown, fallbackKey = 'errors.generic'): string {
  if (err == null) return ''
  if (typeof err === 'string') {
    return translateOrFallback(err, undefined, err)
  }
  if (typeof err === 'object') {
    const e = err as ErrorLike
    const key = pickErrorKey(e)
    if (key) {
      const params = buildParams(e)
      return translateOrFallback(key, params, e.message || String(err))
    }
    if (e.message) return e.message
  }
  return String(err)
}

function buildParams(e: ErrorLike): Record<string, any> | undefined {
  const p: Record<string, any> = {}
  if (e.params && typeof e.params === 'object') return e.params
  if (e.stderr) p.stderr = e.stderr
  if (e.file) p.file = e.file
  if (e.remoteRef) p.remoteRef = e.remoteRef
  if (typeof e.count === 'number') p.count = e.count
  // A plain JS Error's name is always "Error"; only forward it as a
  // parameter when it carries something meaningful.
  if (e.name && e.name !== 'Error') p.name = e.name
  // For checkout/merge conflict errors the Go side may have stuffed
  // a file under .file; surface that as a `files` placeholder for
  // the merge conflict message ("Merge conflict in <file>").
  if (e.file && !p.files) p.files = ` in ${e.file}`
  // Over the Wails bridge a *GitError is a plain Error whose message
  // ends with ": <stderr>". Pull the raw tail out so the {{stderr}}
  // placeholder carries it verbatim. Anchoring on the "(... key=...)"
  // status group keeps parens in earlier args from fooling the match.
  if (!p.stderr && e.message) {
    const tail = e.message.match(/\([^()]*key=[^()]*\):\s?([\s\S]+)/)
    if (tail) p.stderr = tail[1]
    // *CodedError 经 Wails 桥接后只剩 message 字符串，形如
    // "service.x.y: <cause>"（Params 不跨桥）。把 cause 整体作为
    // stderr 占位透出，模板里的 {{stderr}} 才能展示 cause 细节。
    else if (DOTTED_CODE_RE.test(e.message.trim().split(/[\s:(]/)[0])) {
      const sep = e.message.indexOf(': ')
      if (sep >= 0) p.stderr = e.message.slice(sep + 2)
    }
  }
  return Object.keys(p).length ? p : undefined
}

// translateOrFallback tries the catalog. If the key isn't present
// (developer typo, future code path), we degrade gracefully:
//   - if the raw fallback already looks like English and the
//     catalog has a generic message, return the generic message;
//   - otherwise return the fallback untouched so no information
//     is lost.
function translateOrFallback(key: string, params: Record<string, any> | undefined, fallback: string): string {
  // git.error.generic's only job is wrapping raw stderr. If we failed
  // to extract any, the raw message is the best thing to show — never
  // render a "{{stderr}}" skeleton.
  if (key === 'git.error.generic' && !params?.stderr) return fallback
  // i18next's t() return type is `string | TFunctionDetailedResult`
  // depending on the returnDetails flag. We never set that flag, so the
  // runtime value is always a string; the cast keeps TypeScript happy
  // without forcing every caller to narrow the union.
  const resolved = i18n.t(key, params ?? {}) as string
  // A leftover "{{...}}" means a placeholder went unfilled (e.g. a
  // CodedError with a cause we can't map to a param name). The raw
  // message beats a skeleton, so degrade to it.
  if (resolved && resolved !== key && !resolved.includes('{{')) return resolved
  // Unknown git.error.* code: wrap the raw message — prefer the stderr
  // tail when the fallback still carries the GitError status group.
  if (key.startsWith('git.error.') && fallback && fallback !== key) {
    const tail = fallback.match(/\([^()]*key=[^()]*\):\s?([\s\S]+)/)
    const wrapped = i18n.t('git.error.generic', {stderr: tail ? tail[1] : fallback}) as string
    if (wrapped && wrapped !== 'git.error.generic') return wrapped
  }
  return fallback
}
