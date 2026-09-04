// Package gitcli shells out to the system git binary and parses its
// machine-readable output. This is the sole way the app talks to git —
// see the project plan for why (full compatibility with the user's git
// config, credential helpers, hooks, LFS, submodules).
package gitcli

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"time"
)

// defaultTimeout bounds every git invocation so a hung subprocess (e.g.
// waiting on a credential prompt that will never come) can't block the app
// forever. Generous because clone/push on large repos can legitimately take
// minutes.
const defaultTimeout = 3 * time.Minute

// credentialHelperEnv holds the GIT_CONFIG_* entries that register this
// executable as git's ONLY credential helper. Populated once by
// SetCredentialHelper from main; empty in tests, so a test binary is
// never re-executed by git as a helper.
var credentialHelperEnv []string

// SetCredentialHelper registers the current executable as the sole git
// credential helper for every git command the Runner spawns.
//
// Mechanics: git reads multi-valued credential.helper from all config
// layers and queries helpers in order. Command-level config (via the
// GIT_CONFIG_COUNT/KEY/VALUE env vars) sits above every file layer,
// and an empty value resets the accumulated list - so the entries
// below replace the whole chain with just ours:
//
//	GIT_CONFIG_KEY_0=credential.helper  VALUE_0=""      <- reset: drops file-based helpers (GCM 等)
//	GIT_CONFIG_KEY_1=credential.helper  VALUE_1=<exe>   <- ours, the only one
//
// One helper means one source of truth: no GCM popup ever appears; a
// missing credential fails fast (GIT_TERMINAL_PROMPT=0) and surfaces as
// our auth prompt, and every credential git stores/erases goes through
// our DPAPI store. URL-specific helpers (credential.<url>.helper) are
// vanishingly rare and intentionally left untouched by the reset.
//
// The helper value is a bare path (forward slashes, no "!" shell
// form): git treats a value containing "/" as a program path and
// invokes it directly with the protocol verb (get/store/erase) as
// argv[1] - no shell involved, which also works on MinGit installs
// that lack sh.exe. Path form tolerates spaces since the whole value
// is the executable path.
func SetCredentialHelper() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	helper := strings.ReplaceAll(exe, "\\", "/")
	credentialHelperEnv = []string{
		"GIT_CONFIG_COUNT=2",
		"GIT_CONFIG_KEY_0=credential.helper",
		"GIT_CONFIG_VALUE_0=", // reset: drop all file-based helpers
		"GIT_CONFIG_KEY_1=credential.helper",
		"GIT_CONFIG_VALUE_1=" + helper,
	}
}

// networkOpTimeout applies to push/pull/fetch, which can legitimately take
// much longer than local operations on a large repo or slow connection.
const networkOpTimeout = 15 * time.Minute

// Runner executes git commands as subprocesses against a working directory.
type Runner struct {
	gitPath string

	// OnCommand, if set, is invoked after every user-initiated git
	// invocation (those made through RunAsUser/RunAsUserWithStdin) with
	// the captured stdout/stderr and any error. It lets the Wails service
	// layer stream the output to the frontend for the Output panel
	// without forcing every semantic method (CreateBranch, AddRemote, ...)
	// to explicitly plumb the result back. dir/args/stdout/stderr are
	// always populated; err may be nil.
	//
	// Read-only probes (status, rev-parse, log, ...) deliberately do NOT
	// trigger OnCommand — the UI fires them on every refresh and they'd
	// drown the output panel in noise.
	OnCommand func(dir string, args []string, stdout, stderr []byte, err error)

	// asUser depth: incremented by RunAsUser* and decremented after
	// wrapResult. While > 0, every nested Run/RunWithStdin/RunWithProgress
	// is treated as part of the same user operation (so the OnCommand
	// hook fires once at the end of the top-level call rather than for
	// every internal git plumbing command).
	asUserDepth int32
}

// NewRunner creates a Runner. An empty gitPath resolves "git" from PATH.
func NewRunner(gitPath string) *Runner {
	if gitPath == "" {
		gitPath = "git"
	}
	return &Runner{gitPath: gitPath}
}

// Result holds the raw output of a git invocation.
type Result struct {
	Stdout []byte
	Stderr []byte
}

// Run executes git with args in dir.
func (r *Runner) Run(ctx context.Context, dir string, args ...string) (*Result, error) {
	return r.run(ctx, dir, nil, args...)
}

// RunWithStdin is Run, but pipes stdin into the process (used for e.g.
// `git commit -F -` to pass the commit message without shell-quoting risk).
func (r *Runner) RunWithStdin(ctx context.Context, dir string, stdin []byte, args ...string) (*Result, error) {
	return r.run(ctx, dir, stdin, args...)
}

// RunAsUser is like Run, but flags the invocation (and any nested git
// calls triggered by it) as user-initiated so the Runner's OnCommand hook
// fires once at the end. Use this for mutating operations the user
// triggered from the UI (commit, push, branch create, ...). Read-only
// probes should keep using Run to avoid flooding the output panel.
func (r *Runner) RunAsUser(ctx context.Context, dir string, args ...string) (*Result, error) {
	atomic.AddInt32(&r.asUserDepth, 1)
	defer atomic.AddInt32(&r.asUserDepth, -1)
	return r.run(ctx, dir, nil, args...)
}

// RunAsUserWithStdin is the RunAsUser counterpart of RunWithStdin.
func (r *Runner) RunAsUserWithStdin(ctx context.Context, dir string, stdin []byte, args ...string) (*Result, error) {
	atomic.AddInt32(&r.asUserDepth, 1)
	defer atomic.AddInt32(&r.asUserDepth, -1)
	return r.run(ctx, dir, stdin, args...)
}

// RunAsUserWithProgress is the RunAsUser counterpart of RunWithProgress.
// The OnCommand hook is fired once for the whole streaming operation
// (using whatever stdout/stderr git produced at completion time).
func (r *Runner) RunAsUserWithProgress(ctx context.Context, dir string, onLine func(line string), args ...string) (*Result, error) {
	atomic.AddInt32(&r.asUserDepth, 1)
	defer atomic.AddInt32(&r.asUserDepth, -1)
	return r.runWithProgress(ctx, dir, onLine, args...)
}

func (r *Runner) run(ctx context.Context, dir string, stdin []byte, args ...string) (*Result, error) {
	return r.runTimeout(ctx, defaultTimeout, dir, stdin, args...)
}

// runTimeout is run with an explicit timeout - used by OpenMergeTool,
// whose duration is bounded by how long the *user* edits in an external
// GUI (git launches merge tools with --wait), not by git itself.
func (r *Runner) runTimeout(ctx context.Context, timeout time.Duration, dir string, stdin []byte, args ...string) (*Result, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, r.gitPath, args...)
	cmd.Dir = dir
	cmd.Env = sanitizedEnv()
	cmd.SysProcAttr = hideWindowSysProcAttr()
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	// When the context expires (timeout or cancellation) ensure the
	// process is killed *and* its pipes are closed after a short grace
	// period. Without WaitDelay, a subprocess that outlives its parent
	// (e.g. git spawning git-remote-https) keeps stdout/stderr handles
	// pinned, which leaks both the FD and the reader goroutine
	// indefinitely. With WaitDelay, cmd.Wait returns promptly after the
	// delay even if child processes still hold the pipes.
	cmd.Cancel = func() error { return cmd.Process.Kill() }
	cmd.WaitDelay = 5 * time.Second

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	return wrapResult(r, dir, stdout.Bytes(), stderr.Bytes(), ctx, err, timeout, args)
}

// RunWithProgress runs a long-lived network operation (push/pull/fetch),
// streaming each line git writes to stderr to onProgress as it arrives
// (git writes progress with \r for in-place updates, not \n, so this splits
// on both). Used to drive live progress events instead of waiting for the
// whole operation to finish before showing any output.
func (r *Runner) RunWithProgress(ctx context.Context, dir string, onLine func(line string), args ...string) (*Result, error) {
	return r.runWithProgress(ctx, dir, onLine, args...)
}

func (r *Runner) runWithProgress(ctx context.Context, dir string, onLine func(line string), args ...string) (*Result, error) {
	ctx, cancel := context.WithTimeout(ctx, networkOpTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, r.gitPath, args...)
	cmd.Dir = dir
	cmd.Env = sanitizedEnv()
	cmd.SysProcAttr = hideWindowSysProcAttr()
	// Long-running network operations (push/pull/fetch) are the most
	// likely to spawn child processes (git-remote-https, ssh, git-lfs)
	// and the most likely to be cancelled by the user. Without
	// WaitDelay, a cancelled fetch would block the reader goroutine on
	// cmd.Wait() indefinitely, holding the lineStreamingWriter and its
	// captured stderr alive.
	cmd.Cancel = func() error { return cmd.Process.Kill() }
	cmd.WaitDelay = 5 * time.Second

	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	stderr := &lineStreamingWriter{onLine: onLine}
	cmd.Stderr = stderr

	err := cmd.Run()
	return wrapResult(r, dir, stdout.Bytes(), stderr.buf.Bytes(), ctx, err, networkOpTimeout, args)
}

func wrapResult(r *Runner, dir string, stdout, stderr []byte, ctx context.Context, err error, timeout time.Duration, args []string) (*Result, error) {
	result := &Result{Stdout: stdout, Stderr: stderr}
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			err = fmt.Errorf("git %s timed out after %s", strings.Join(args, " "), timeout)
		} else {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				err = newGitError(args, exitErr.ExitCode(), string(stderr))
			}
		}
	}
	// Only fire OnCommand at the outermost level of a user-initiated call,
	// so a single "commit" produces one output entry, not one per plumbing
	// command git might run internally.
	if r != nil && r.OnCommand != nil && atomic.LoadInt32(&r.asUserDepth) == 1 {
		r.OnCommand(dir, args, stdout, stderr, err)
	}
	if err != nil {
		return result, err
	}
	return result, nil
}

// lineStreamingWriter buffers everything written (for error reporting on
// failure) while also invoking onLine for each complete line as it arrives,
// splitting on \r or \n since git uses \r for in-place progress updates.
//
// Two caps prevent unbounded memory growth on misbehaving or hostile git
// installs:
//
//  1. The total stderr buffer is capped at maxStderrBytes (4 MiB) — git push
//     failures can otherwise produce hundreds of MB of diagnostic text.
//  2. The pending partial-line buffer is periodically copied into a fresh
//     slice once it has been fully drained; without this, a long run of
//     \r-only progress (no \n) would leave the backing array pinned at
//     the high-water mark forever.
type lineStreamingWriter struct {
	buf       bytes.Buffer
	pending   []byte
	onLine    func(string)
	truncated bool
}

// Conservative bound on captured stderr. Anything beyond this is dropped
// silently; the user already has git's progress stream and the diff/error
// panels won't display more than a screenful anyway.
const maxStderrBytes = 4 << 20

func (w *lineStreamingWriter) Write(p []byte) (int, error) {
	// Cap the total stderr buffer. Grow the local writeup copy up to the
	// cap, then drop the rest. We still report len(p) as written so git
	// doesn't see a broken pipe and abort; the alternative (returning a
	// short write) would make git fall over on the very data we want to
	// ignore.
	if !w.truncated {
		room := maxStderrBytes - w.buf.Len()
		if room < 0 {
			room = 0
		}
		chunk := p
		if len(chunk) > room {
			chunk = chunk[:room]
			w.truncated = true
		}
		if len(chunk) > 0 {
			w.buf.Write(chunk)
		}
	}

	w.pending = append(w.pending, p...)
	for {
		idx := bytes.IndexAny(w.pending, "\r\n")
		if idx == -1 {
			break
		}
		line := string(w.pending[:idx])
		// Re-slice past the newline. This advances the head pointer but
		// the backing array is shared; if pending stays small this is
		// fine, but after we've consumed most of it we copy the tail
		// into a fresh slice to release the prefix to the GC.
		w.pending = w.pending[idx+1:]
		if cap(w.pending) > 64 && len(w.pending)*4 < cap(w.pending) {
			w.pending = append([]byte(nil), w.pending...)
		}
		if line != "" && w.onLine != nil {
			w.onLine(line)
		}
	}
	return len(p), nil
}

// sanitizedEnv disables interactive credential prompts: with no terminal
// attached, git must fail fast with a clean stderr message instead of
// hanging indefinitely waiting for input that will never arrive.
//
// GIT_OPTIONAL_LOCKS=0 is the critical one for background refresh loops:
// by default `git status` opportunistically refreshes the index stat cache
// and rewrites .git/index (creating .git/index.lock first). Since we watch
// .git with fsnotify, that write fires an event -> "repo:changed" ->
// frontend full refresh -> `git status` again -> rewrite again, which on
// racy-mtime repositories (or when an IDE runs its own `git status`)
// becomes a self-sustaining ~1s refresh storm that eats CPU on every
// registered repo. VSCode/JetBrains set the same variable for exactly
// this reason. Write commands (commit/add/checkout...) explicitly want
// the index lock, but those pass --no-optional-locks-equivalent behavior
// anyway: the variable only disables *opportunistic* locking during read
// commands, never the locking of real index updates.
func sanitizedEnv() []string {
	base := os.Environ()
	extra := []string{
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
		// Allowlist the transport protocols git may use, for every
		// invocation AND anything it spawns (submodule fetch, LFS, …).
		// This is what neuters `clone ext::sh -c <cmd>` and the other
		// remote-helper command-execution transports regardless of how
		// the URL slipped through. `file` stays enabled: local-path
		// clones and `worktree add` need it.
		"GIT_ALLOW_PROTOCOL=http:https:ssh:git:file:ftp:ftps",
	}
	// A fresh slice so the two appends can't alias os.Environ's backing
	// array. Register our credential helper (see SetCredentialHelper);
	// env entries don't show up in the git:output command display.
	out := make([]string, 0, len(base)+len(extra)+len(credentialHelperEnv))
	out = append(out, base...)
	out = append(out, extra...)
	out = append(out, credentialHelperEnv...)
	return out
}

// CheckInstalled reports whether a git executable can be found on PATH.
func (r *Runner) CheckInstalled() error {
	if _, err := exec.LookPath(r.gitPath); err != nil {
		return fmt.Errorf("git executable not found on PATH: %w", err)
	}
	return nil
}

// Version returns the output of `git --version`, or an error if git isn't
// installed/reachable.
func (r *Runner) Version(ctx context.Context) (string, error) {
	if err := r.CheckInstalled(); err != nil {
		return "", err
	}
	res, err := r.Run(ctx, "", "--version")
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(res.Stdout)), nil
}
