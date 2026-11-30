// Package service is the orchestration layer bound to Wails — it ties
// together gitcli/graph/watcher and defines the API surface callable from
// the frontend. Kept separate from app.go so it stays testable with plain
// `go test` (no WebView runtime dependency).
package service

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"kugit/internal/appstate"
	"kugit/internal/gitcli"
	"kugit/internal/gitmodel"
	"kugit/internal/graph"
	"kugit/internal/i18n"
	"kugit/internal/watcher"
)

// ErrCloneBusy is returned when a second clone is requested while one is
// still running. Concurrency here isn't unsafe per se, but two clones
// would interleave their progress lines into one "clone" op stream and
// the status bar would show the wrong phases/percentages.
//
// We expose this both as a sentinel (errors.Is(err, ErrCloneBusy) works)
// and as a *i18n.CodedError so the frontend can render the localized
// message via its own catalog. The i18n package's AsCoded() helper
// unwraps to the structured form, and the Wails bridge emits the Code
// + Params over the wire.
var ErrCloneBusy = i18n.New("service.clone.busy")

// RepoService is bound to Wails as the app's JS-callable API surface.
type RepoService struct {
	ctx    context.Context
	runner *gitcli.Runner
	state  *appstate.State

	// emitQueue feeds the single dispatcher goroutine started in Startup.
	// See emitAsync for why this exists.
	emitQueue chan emitJob

	// mu guards stopWatch across Wails RPC calls. Wails v2 (v2.14) runs
	// every dispatchMessage in its own goroutine, so concurrent binding
	// calls are real (verified in internal/frontend/dispatcher/dispatcher.go:
	// `go f.dispatchMessage(message)`). The auth gate below even depends
	// on that: CloneRepository parks in withAuthRetry while the prompt's
	// SubmitAuthCredential arrives as a separate, concurrent call.
	mu        sync.Mutex
	stopWatch func()

	// activeClone is 1 while a clone runs, so CloneRepository can reject
	// concurrent clones with ErrCloneBusy (see ErrCloneBusy).
	activeClone atomic.Bool

	// authMu guards authWait: the current credential-prompt gate network
	// operations park on after an auth:failed event. See awaitAuthAnswer.
	authMu   sync.Mutex
	authWait *authGate

	// statusPollInterval is how often the status poller (startStatusPoll)
	// re-runs `git status` while a repo is open. A field (not a const) so
	// tests can shrink it; production value is statusPollIntervalDefault.
	statusPollInterval time.Duration

	// windowIsMinimised lets the status poller skip ticks nobody can see.
	// main.go injects the real window implementation before app.Run; tests
	// keep the constructor default. Same for emitFn/pickDir: RepoService
	// itself never imports Wails — the closures are injected so this
	// package stays testable with plain `go test`.
	windowIsMinimised func() bool

	// emitFn forwards a named event + payload to the frontend (the Wails
	// Events.Emit bridge in production; nil in tests → events dropped).
	emitFn func(name string, payload interface{})

	// pickDir opens a native directory chooser and returns the chosen
	// path ("" on cancel). nil in tests → callers report unavailable.
	pickDir func(title string) (string, error)

	// quitApplication tears the app down after a silent update install
	// has been scheduled (main.go injects app.Quit; nil in tests →
	// ApplyUpdate succeeds without exiting).
	quitApplication func()

	// userOpMu guards userOpDir/userOpDoneAt: the repo path and completion
	// time of the most recent user-initiated git command (Runner.RunAsUser*
	// — recorded in handleCommandOutput). The status poller consults them
	// to swallow the echo of our own mutations. See recentUserOp.
	userOpMu     sync.Mutex
	userOpDir    string
	userOpDoneAt time.Time

	// updater is the self-update binding state. Initialised in
	// main.go via RepoService.InitUpdater; nil if not initialised
	// (e.g. unit tests).
	updater *updateBinding
}

// emitJob is one queued Wails event. droppable marks high-volume,
// semantics-tolerant events (git:progress) that may be discarded when the
// queue is full rather than blocking the caller.
type emitJob struct {
	name      string
	payload   interface{}
	droppable bool
}

// emitQueueSize bounds pending events. A large `git fetch --progress` can
// produce tens of thousands of progress lines; an unbounded queue (or one
// goroutine per event) would hold tens of thousands of payloads at once if
// EventsEmit stalls while the frontend is busy.
const emitQueueSize = 256

// statusPollIntervalDefault is the production cadence of the status
// poller (see startStatusPoll). 2s keeps external edits noticeable within
// a couple of seconds while a warm `git status` costs only tens of
// milliseconds — and never rewrites the index: sanitizedEnv sets
// GIT_OPTIONAL_LOCKS=0, so polling cannot itself fire the fsnotify
// watcher and loop.
const statusPollIntervalDefault = 2 * time.Second

// userOpEchoMargin widens the echo-suppression window past one poll
// interval: the poller observes a user operation's fingerprint change on
// its next tick, which can be up to one full interval after the op
// completed. See recentUserOp.
const userOpEchoMargin = 500 * time.Millisecond

// NewRepoService constructs a RepoService backed by runner.
func NewRepoService(runner *gitcli.Runner) *RepoService {
	state, _ := appstate.Load() // a missing/corrupt state file just starts empty, not fatal
	s := &RepoService{
		runner:             runner,
		state:              state,
		emitQueue:          make(chan emitJob, emitQueueSize),
		statusPollInterval: statusPollIntervalDefault,
		windowIsMinimised:  func() bool { return false },
	}

	// Stream every git invocation's stdout/stderr/err to the frontend so the
	// Output panel can show it. We attach the hook here (rather than in
	// each semantic method) so adding new gitcli calls keeps working.
	runner.OnCommand = s.handleCommandOutput
	return s
}

// OutputEvent is emitted on "git:output" after every user-initiated git
// invocation, so the Output panel can show what was actually run, what it
// produced, and whether it failed. Only "user-initiated" calls surface
// here — i.e. those made through Runner.RunAsUser*. Read-only probes
// (status, rev-parse, log, branch listing, ...) deliberately do NOT
// emit, since they'd otherwise flood the panel on every refresh.
type OutputEvent struct {
	Op      string `json:"op"`      // user-facing label, derived from args (e.g. "commit", "checkout")
	Dir     string `json:"dir"`     // repo path (empty for non-repo commands like --version)
	Command string `json:"command"` // argv[1..] joined, e.g. "commit -F -"
	Stdout  string `json:"stdout"`  // git's stdout
	Stderr  string `json:"stderr"`  // git's stderr
	OK      bool   `json:"ok"`      // true iff err is nil
	Error   string `json:"error"`   // populated when OK is false; always present (no omitempty: a missing field arrives as undefined in JS and crashes the output panel)
}

// opFromArgs labels an event using the first arg, which is the git
// subcommand (e.g. "commit", "rev-parse", "push"). The runner invokes git
// via `exec.CommandContext(ctx, r.gitPath, args...)`, so args[0] is the
// subcommand itself.
func opFromArgs(args []string) string {
	if len(args) == 0 {
		return ""
	}
	return args[0]
}

// emitAsync is the safe way to forward a Wails event from a synchronous
// runner callback. Wails' EventsEmit is documented as non-blocking, but in
// practice it can briefly block if the JS event bus buffer is full (e.g.
// while the frontend is busy rendering a long diff or stuck on a sync
// JSON.parse). Calling EventsEmit synchronously from inside a git
// command's Wait() / stderr-pump path means a stuck frontend can block
// the runner, which in turn blocks any other UI action waiting on the
// same service call.
//
// Events are funneled into a bounded queue drained by one dispatcher
// goroutine (started in Startup) instead of one fire-and-forget goroutine
// per event: a stalled EventsEmit during a large `git fetch --progress`
// would otherwise accumulate tens of thousands of short-lived goroutines,
// each holding a copy of the event payload. Non-droppable events
// (git:output, repo:changed) block until queued or the app shuts down;
// droppable ones (git:progress) are discarded when the queue is full -
// progress lines are redundant by design (the frontend throttles merges
// them at 80ms anyway).
func (s *RepoService) emitAsync(eventName string, payload interface{}) {
	s.enqueueEmit(eventName, payload, false)
}

func (s *RepoService) emitAsyncDroppable(eventName string, payload interface{}) {
	s.enqueueEmit(eventName, payload, true)
}

func (s *RepoService) enqueueEmit(eventName string, payload interface{}, droppable bool) {
	if s.ctx == nil {
		return
	}
	job := emitJob{name: eventName, payload: payload, droppable: droppable}
	if droppable {
		select {
		case s.emitQueue <- job:
		default:
		}
		return
	}
	select {
	case s.emitQueue <- job:
	case <-s.ctx.Done():
	}
}

func (s *RepoService) startEmitDispatcher() {
	go func() {
		for {
			select {
			case <-s.ctx.Done():
				return
			case job := <-s.emitQueue:
				s.emitNow(job)
			}
		}
	}()
}

func (s *RepoService) emitNow(job emitJob) {
	defer func() {
		if r := recover(); r != nil {
			slog.Warn(fmt.Sprintf("async emit %q panicked: %v", job.name, r))
		}
	}()
	if s.emitFn != nil {
		s.emitFn(job.name, job.payload)
	}
}

func (s *RepoService) handleCommandOutput(dir string, args []string, stdout, stderr []byte, err error) {
	// Stamp the completion of a user-initiated git command: the status
	// poller's echo suppression (recentUserOp) needs to know when our own
	// mutations finished. This hook only fires for RunAsUser* calls, so
	// background probes never refresh the stamp.
	s.userOpMu.Lock()
	s.userOpDir = dir
	s.userOpDoneAt = time.Now()
	s.userOpMu.Unlock()

	if s.ctx == nil {
		return
	}
	evt := OutputEvent{
		Op:      opFromArgs(args),
		Dir:     dir,
		Command: strings.Join(args, " "),
		Stdout:  string(stdout),
		Stderr:  string(stderr),
		OK:      err == nil,
	}
	if err != nil {
		evt.Error = err.Error()
	}
	s.emitAsync("git:output", evt)

	if err != nil && isAuthFailure(err) {
		// Auth failures additionally raise a dedicated event so the
		// frontend can open the credential prompt (username/password for
		// HTTPS, an SSH hint for publickey failures) instead of leaving
		// the user staring at a raw "could not read Username" dump.
		s.emitAsync("auth:failed", authFailedEvent{
			Dir:     dir,
			Host:    hostFromAuthError(stderr),
			SSH:     isSSHAuthError(stderr),
			Command: evt.Command,
			Message: strings.TrimSpace(string(stderr)),
		})
	}
}

// isAuthFailure reports whether err is a git failure caused by missing or
// rejected credentials (as opposed to a network/merge/other failure).
func isAuthFailure(err error) bool {
	var gitErr *gitcli.GitError
	return errors.As(err, &gitErr) && gitErr.Category == gitcli.ErrorAuthFailed
}

// authFailedEvent is the payload of "auth:failed": a user-initiated git
// command failed on credentials. Host is best-effort parsed from git's
// stderr so the prompt can prefill it; SSH marks publickey failures
// where a username/password pair would not help.
type authFailedEvent struct {
	Dir     string `json:"dir"`
	Host    string `json:"host,omitempty"`
	SSH     bool   `json:"ssh,omitempty"`
	Command string `json:"command,omitempty"`
	Message string `json:"message"`
}

// authGate is the state of one outstanding credential prompt: every
// network operation parked in awaitAuthAnswer shares the current gate.
// Closing submitted (SubmitAuthCredential) broadcasts "credentials were
// saved, re-run"; closing cancelled (CancelAuthPrompt) broadcasts "the
// user gave up". Channels are closed rather than sent on so any number
// of concurrent waiters all wake.
type authGate struct {
	submitted chan struct{}
	cancelled chan struct{}
}

// authPromptTimeout bounds how long an operation parks on the prompt:
// the user may walk away, and the Wails call (whose spinner the dialog
// is showing) must eventually unwind instead of hanging until app exit.
const authPromptTimeout = 10 * time.Minute

// awaitAuthAnswer blocks until the user answers the auth prompt opened by
// the auth:failed event. true = credentials were saved, the caller should
// re-run its git command (the helper will supply them); false = cancel,
// timeout or shutdown: give up.
func (s *RepoService) awaitAuthAnswer() bool {
	if s.ctx == nil {
		return false // no runtime (tests): nobody can answer a prompt
	}
	s.authMu.Lock()
	if s.authWait == nil {
		s.authWait = &authGate{
			submitted: make(chan struct{}),
			cancelled: make(chan struct{}),
		}
	}
	g := s.authWait
	s.authMu.Unlock()

	timer := time.NewTimer(authPromptTimeout)
	defer timer.Stop()
	select {
	case <-g.submitted:
		return true
	case <-g.cancelled:
		return false
	case <-s.ctx.Done():
		return false
	case <-timer.C:
		return false
	}
}

// SubmitAuthCredential is the auth prompt's "重试" button: it persists the
// entered credential (git's next run of the failed command gets it from
// our helper) and wakes every parked operation to re-run. Rejected by the
// server, git itself erases the credential via the helper's erase verb,
// so a wrong entry never lingers in the store.
func (s *RepoService) SubmitAuthCredential(protocol, host, username, password string) error {
	if err := s.SaveCredential(protocol, host, username, password); err != nil {
		return err
	}
	s.authMu.Lock()
	g := s.authWait
	s.authWait = nil // a future prompt gets a fresh gate
	s.authMu.Unlock()
	if g != nil {
		close(g.submitted)
	}
	return nil
}

// CancelAuthPrompt is the auth prompt's "取消" button: every parked
// operation gives up with its original auth error.
func (s *RepoService) CancelAuthPrompt() {
	s.authMu.Lock()
	g := s.authWait
	s.authWait = nil
	s.authMu.Unlock()
	if g != nil {
		close(g.cancelled)
	}
}

// withAuthRetry runs a network git operation with interactive credential
// retry. When git rejects or asks for credentials, the failure has
// already been surfaced as an "auth:failed" event (handleCommandOutput)
// which opens the auth prompt; this call then parks until the user
// answers and re-runs op. A re-run that is rejected again re-emits
// auth:failed (re-opening the prompt with the fresh stderr), so the
// loop naturally cycles wrong-password -> re-prompt. SSH publickey
// failures are excluded: no username/password can fix them, and their
// toast guidance is emitted by the frontend - parking would just hang.
func (s *RepoService) withAuthRetry(op func() error) error {
	for {
		err := op()
		if err == nil || !isAuthFailure(err) {
			return err
		}
		var gitErr *gitcli.GitError
		if errors.As(err, &gitErr) && isSSHAuthError([]byte(gitErr.Stderr)) {
			return err
		}
		if !s.awaitAuthAnswer() {
			if s.ctx != nil && s.ctx.Err() != nil {
				return err // app shutting down: keep the raw error
			}
			return i18n.New("service.credential.cancelled").WithCause(err)
		}
	}
}

// hostFromAuthError digs the remote host out of the failure text.
// Patterns covered (lowercased for matching):
//
//	fatal: Authentication failed for 'https://gitlab.com/x.git'
//	fatal: could not read Username for 'https://gitlab.com': ...
//	git@gitlab.com: Permission denied (publickey).
func hostFromAuthError(stderr []byte) string {
	lower := strings.ToLower(string(stderr))
	// URL form: extract scheme://host[:port]
	if i := strings.Index(lower, "://"); i > 0 {
		rest := lower[i+3:]
		for _, sep := range []string{"/", "'", "\"", " ", "\n", ":"} {
			if j := strings.Index(rest, sep); j >= 0 {
				rest = rest[:j]
			}
		}
		if rest != "" && strings.Contains(rest, ".") {
			return rest
		}
	}
	// SCP-like form: user@host:
	if i := strings.Index(lower, "@"); i > 0 {
		rest := lower[i+1:]
		if j := strings.IndexByte(rest, ':'); j > 0 {
			host := rest[:j]
			if strings.Contains(host, ".") && !strings.ContainsAny(host, " \t") {
				return host
			}
		}
	}
	return ""
}

// isSSHAuthError distinguishes publickey failures (SSH remotes: a
// username/password won't help, the user needs a key) from HTTPS auth
// failures.
func isSSHAuthError(stderr []byte) bool {
	return strings.Contains(strings.ToLower(string(stderr)), "(publickey)")
}

// Startup stores the app context and starts the event dispatcher. Called
// from App.ServiceStartup during application startup; the context stays
// valid until shutdown.
func (s *RepoService) Startup(ctx context.Context) {
	s.ctx = ctx
	s.startEmitDispatcher()
}

// SetEventEmitter wires the frontend event sink (main.go injects the Wails
// Events.Emit bridge; tests leave it nil and events are dropped).
func (s *RepoService) SetEventEmitter(fn func(name string, payload interface{})) {
	s.emitFn = fn
}

// SetDirectoryPicker wires the native directory chooser (main.go injects
// the Wails dialog bridge; tests leave it nil).
func (s *RepoService) SetDirectoryPicker(fn func(title string) (string, error)) {
	s.pickDir = fn
}

// SetWindowMinimisedCheck wires the minimised-state probe used by the
// status poller (main.go injects the real window's IsMinimised; the
// constructor default reports false).
func (s *RepoService) SetWindowMinimisedCheck(fn func() bool) {
	s.windowIsMinimised = fn
}

// SetQuitApplication wires the shutdown used to hand control over to the
// scheduled silent installer (main.go injects app.Quit; tests leave it
// nil → ApplyUpdate succeeds without exiting).
func (s *RepoService) SetQuitApplication(fn func()) {
	s.quitApplication = fn
}

func (s *RepoService) saveState() error {
	if err := s.state.Save(); err != nil {
		slog.Warn(fmt.Sprintf("failed to persist app state: %v", err))
		return err
	}
	return nil
}

// EnvironmentInfo reports whether the system git binary was found and its
// version, so the frontend can decide between showing the app or a blocking
// "git not found" screen.
type EnvironmentInfo struct {
	GitFound   bool   `json:"gitFound"`
	GitVersion string `json:"gitVersion"`
	Error      string `json:"error,omitempty"`
}

// CheckEnvironment verifies the system git binary is available.
func (s *RepoService) CheckEnvironment() EnvironmentInfo {
	version, err := s.runner.Version(context.Background())
	if err != nil {
		return EnvironmentInfo{GitFound: false, Error: err.Error()}
	}
	return EnvironmentInfo{GitFound: true, GitVersion: version}
}

// RepoInfo describes a successfully opened repository (used when entering
// the repo detail view).
type RepoInfo struct {
	Path string `json:"path"`
}

// OpenRepository validates that path is inside a git working tree and
// returns its root, for entering the repo detail view.
func (s *RepoService) OpenRepository(path string) (*RepoInfo, error) {
	res, err := s.runner.Run(context.Background(), path, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, err
	}
	root := filepath.FromSlash(strings.TrimSpace(string(res.Stdout)))
	return &RepoInfo{Path: root}, nil
}

// Status returns the working tree/index status for repoPath.
//
// --untracked-files=all: git's default ("normal") collapses an entirely
// untracked directory into a single "?? dir/" line instead of listing the
// files inside it, so a newly-added folder would otherwise show as one
// row in the 变更 panel with its contents invisible (and un-stageable
// one-by-one). "all" makes git recurse and report every untracked file
// individually, matching what other git GUIs show by default.
func (s *RepoService) Status(repoPath string) (*gitmodel.StatusResult, error) {
	res, err := s.runner.Run(context.Background(), repoPath, "status", "--porcelain=v2", "--branch", "--ahead-behind", "--untracked-files=all", "-z")
	if err != nil {
		return nil, err
	}
	return gitcli.ParseStatus(res.Stdout)
}

// ListTreeEntries returns the directories and submodules directly below
// relPath in repoPath ("" = repo root), one level per call. The repo panel
// tree expands lazily, calling this once per expanded node.
func (s *RepoService) ListTreeEntries(repoPath string, relPath string) ([]gitcli.TreeEntry, error) {
	return s.runner.ListTreeEntries(context.Background(), repoPath, relPath)
}

// ListDirFiles returns the regular files directly inside relPath in
// repoPath ("" = repo root), one level per call. Backs the file browser
// panel: unlike ListTreeEntries (folders/submodules only, for the repo
// tree navigator), this lists actual files so the panel can show what's
// in the directory the user clicked, then offer Blame/file-history on them.
func (s *RepoService) ListDirFiles(repoPath string, relPath string) ([]gitcli.DirFileEntry, error) {
	return s.runner.ListDirFiles(context.Background(), repoPath, relPath)
}

// DiffFile returns the line-level diff for a single path: working tree vs
// index when staged is false, index vs HEAD when staged is true.
func (s *RepoService) DiffFile(repoPath, path string, staged bool) (*gitmodel.FileDiff, error) {
	raw, err := s.workingPatch(repoPath, path, staged, "-U3")
	if err != nil {
		return nil, err
	}
	d := gitcli.ParseDiff(path, raw)
	if len(d.Hunks) > 0 && !strings.Contains(string(raw), "\ndiff --git ") && !strings.Contains(string(raw), "\nold mode ") {
		d.PatchID = fmt.Sprintf("%x", sha256.Sum256(raw))
	}
	return d, nil
}
func (s *RepoService) workingPatch(repo, path string, staged bool, contextArg string) ([]byte, error) {
	if path == "" {
		return nil, errors.New("missing path")
	}
	args := []string{"--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", contextArg}
	if staged {
		args = append(args, "--cached")
	}
	res, err := s.runner.Run(context.Background(), repo, append(args, "--", path)...)
	if err != nil {
		return nil, err
	}
	return res.Stdout, nil
}

// ApplyDiffHunk updates the index only if the displayed patch still matches.
func (s *RepoService) ApplyDiffHunk(repo, path string, staged bool, id string, index int) error {
	raw, err := s.workingPatch(repo, path, staged, "-U3")
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", sha256.Sum256(raw)) != id {
		return i18n.New("diff.stale")
	}
	parts := strings.Split(string(raw), "\n@@ ")
	if index < 0 || index >= len(parts)-1 || strings.Contains(string(raw), "\ndiff --git ") || strings.Contains(string(raw), "\nold mode ") {
		return errors.New("invalid hunk")
	}
	patch := parts[0] + "\n@@ " + parts[index+1]
	if index+2 < len(parts) {
		patch += "\n"
	}
	args := []string{"apply", "--cached", "--whitespace=nowarn"}
	if staged {
		args = append(args, "--reverse")
	}
	_, err = s.runner.RunAsUserWithStdin(context.Background(), repo, []byte(patch), args...)
	return err
}

// DiffFileAtCommit returns the diff for a single path at a specific commit
// (i.e. what that commit changed about the file, equivalent to
// `git show <sha> --no-color -U3 -- <path>`). Used by the commit-detail
// panel to let users click a file and see what that commit did to it.
func (s *RepoService) DiffFileAtCommit(repoPath, sha, path string) (*gitmodel.FileDiff, error) {
	raw, err := s.commitPatch(repoPath, sha, path, "-U3")
	if err != nil {
		return nil, err
	}
	return gitcli.ParseDiff(path, raw), nil
}

// CompareEntry is one file in a two-commit comparison.
type CompareEntry struct {
	Path   string `json:"path"`
	Status string `json:"status"` // A=added, M=modified, D=deleted, R100=renamed
}

func (s *RepoService) review(repo, a, b, mode string, opts []string, path string) ([]byte, error) {
	for _, sha := range []string{a, b} {
		if (len(sha) != 40 && len(sha) != 64) || strings.Trim(sha, "0123456789abcdefABCDEF") != "" {
			return nil, errors.New("invalid commit ID")
		}
	}
	cmd := "diff"
	refs := []string{a, b}
	switch mode {
	case "direct":
	case "base":
		refs = []string{a + "..." + b}
	case "stash":
		refs = []string{b + "^1", b}
	case "untracked":
		cmd = "diff-tree"
		refs = []string{"--root", "--no-commit-id", "-r", b + "^3"}
	default:
		return nil, errors.New("invalid comparison mode")
	}
	args := append([]string{"--literal-pathspecs", cmd, "--no-renames"}, opts...)
	args = append(args, refs...)
	args = append(args, "--")
	if path != "" {
		args = append(args, path)
	}
	res, err := s.runner.Run(context.Background(), repo, args...)
	if err != nil {
		return nil, err
	}
	return res.Stdout, nil
}

func (s *RepoService) ListCompareFiles(repo, a, b, mode string) ([]CompareEntry, error) {
	entries := []CompareEntry{}
	list := func(m string) error {
		raw, err := s.review(repo, a, b, m, []string{"--name-status", "-z"}, "")
		if err != nil {
			return err
		}
		fields := strings.Split(string(raw), "\x00")
		for i := 0; i+1 < len(fields); i += 2 {
			status := fields[i]
			if m == "untracked" {
				status = "?"
			}
			entries = append(entries, CompareEntry{Status: status, Path: fields[i+1]})
		}
		return nil
	}
	if err := list(mode); err != nil {
		return nil, err
	}
	if mode == "stash" {
		res, err := s.runner.Run(context.Background(), repo, "rev-list", "--parents", "-1", b)
		if err != nil {
			return nil, err
		}
		if len(strings.Fields(string(res.Stdout))) == 4 {
			if err := list("untracked"); err != nil {
				return nil, err
			}
		}
	}
	return entries, nil
}

func (s *RepoService) DiffFileBetween(repo, a, b, path, mode string) (*gitmodel.FileDiff, error) {
	raw, err := s.review(repo, a, b, mode, []string{"--no-color", "--no-ext-diff", "--no-textconv", "-p", "-U3"}, path)
	if err != nil {
		return nil, err
	}
	return gitcli.ParseDiff(path, raw), nil
}

// --- Multi-repo list (groups + registered repos) ---

// RepoSummary is one entry in the multi-repo list: static registry info
// (path/name/group) plus live-computed branch/ahead-behind.
type RepoSummary struct {
	Path      string `json:"path"`
	Name      string `json:"name"`
	GroupID   string `json:"groupId,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Upstream  string `json:"upstream,omitempty"`
	Ahead     int    `json:"ahead"`
	Behind    int    `json:"behind"`
	RepoState string `json:"repoState,omitempty"` // "" (normal) is omitted; otherwise "merging"/"rebasing"/"cherry_picking"
	Error     string `json:"error,omitempty"`
}

func (s *RepoService) summarize(repo appstate.Repo) RepoSummary {
	summary := RepoSummary{Path: repo.Path, Name: repo.Name, GroupID: repo.GroupID}
	if state := gitcli.DetectRepoState(repo.Path); state != gitcli.RepoStateNormal {
		summary.RepoState = string(state)
	}
	branch, upstream, ahead, behind, err := s.runner.BranchAheadBehind(context.Background(), repo.Path)
	if err != nil {
		summary.Error = err.Error()
		return summary
	}
	summary.Branch = branch
	summary.Upstream = upstream
	summary.Ahead = ahead
	summary.Behind = behind
	return summary
}

// listReposConcurrency bounds how many repos are inspected at once: enough to
// hide per-process startup latency, few enough not to swamp the machine or a
// network drive when many repos are registered.
const listReposConcurrency = 8

// ListRepos returns all registered repos with live branch/ahead-behind info,
// in registration order. Repos are inspected concurrently, since each one
// costs at least one git process.
func (s *RepoService) ListRepos() []RepoSummary {
	repos := append([]appstate.Repo(nil), s.state.Repos...)
	summaries := make([]RepoSummary, len(repos))
	sem := make(chan struct{}, listReposConcurrency)
	var wg sync.WaitGroup
	for i, r := range repos {
		wg.Add(1)
		sem <- struct{}{}
		go func(i int, r appstate.Repo) {
			defer wg.Done()
			defer func() { <-sem }()
			summaries[i] = s.summarize(r)
		}(i, r)
	}
	wg.Wait()
	return summaries
}

// ListGroups returns all repo groups.
func (s *RepoService) ListGroups() []appstate.Group {
	if s.state.Groups == nil {
		return []appstate.Group{}
	}
	return s.state.Groups
}

// AddGroup creates a new repo group.
func (s *RepoService) AddGroup(name string) (appstate.Group, error) {
	group := s.state.AddGroup(name)
	return group, s.saveState()
}

// RenameGroup updates a group's display name.
func (s *RepoService) RenameGroup(id, name string) error {
	s.state.RenameGroup(id, name)
	return s.saveState()
}

// DeleteGroup removes a group; repos in it become ungrouped.
func (s *RepoService) DeleteGroup(id string) error {
	s.state.DeleteGroup(id)
	return s.saveState()
}

// AddRepoOutcome is the structured result of "register a directory as repo"
// operations. A directory that isn't a git repo is NOT an error here - it's
// reported as NotGit=true + Dir so the frontend can offer `git init`.
// Structuring it as a return value (instead of a prefixed error message)
// keeps the frontend independent from wails' error serialization format.
type AddRepoOutcome struct {
	Repo   *RepoSummary `json:"repo,omitempty"`   // set when the repo was registered
	NotGit bool         `json:"notGit,omitempty"` // dir exists but has no .git
	Dir    string       `json:"dir,omitempty"`    // the directory in question (for the init prompt)
}

// AddRepositoryDialog opens a native directory picker and registers the
// chosen directory (if it's a valid git repo) into groupID. Returns nil, nil
// on cancel. When the directory is not a git repo yet, the outcome carries
// NotGit=true + Dir so the UI can offer to initialize it.
func (s *RepoService) AddRepositoryDialog(groupID string) (*AddRepoOutcome, error) {
	dir, err := s.pickDir("Select a Git repository folder")
	if err != nil {
		return nil, err
	}
	if dir == "" {
		return nil, nil
	}
	return s.AddRepoToList(dir, groupID)
}

// InitRepository runs `git init` in dir and registers it into groupID.
// Called after the user confirms the "not a git repo" prompt.
func (s *RepoService) InitRepository(dir, groupID string) (*RepoSummary, error) {
	if err := s.runner.InitRepository(context.Background(), dir); err != nil {
		return nil, err
	}
	outcome, err := s.AddRepoToList(dir, groupID)
	if err != nil {
		return nil, err
	}
	return outcome.Repo, nil
}

// PickDirectory opens a native directory picker and returns the chosen
// absolute path ("" when the user cancels). Used by the clone dialog to
// pick a destination parent folder.
func (s *RepoService) PickDirectory(title string) (string, error) {
	if s.pickDir == nil {
		return "", errors.New("directory picker not available")
	}
	return s.pickDir(title)
}

// OpenInExplorer reveals the given directory in the system file manager
// (Windows Explorer). exec.Command with ExplorerRevealFlow (explorer.exe
// path,open) shows the folder itself rather than its parent with the
// folder selected, which is what "在资源管理器中打开" means here.
//
// dir is validated to be a real local directory inside a registered repo
// before it is handed to explorer.exe: without this a caller could pass a
// UNC path like \\attacker\share and trigger an outbound SMB auth
// (NTLM-relay bait) just by "opening a folder".
func (s *RepoService) OpenInExplorer(dir string) error {
	if dir == "" {
		return nil
	}
	clean, err := s.resolveRepoLocalDir(dir)
	if err != nil {
		return err
	}
	// explorer.exe always exits with code 1 even on success, so we ignore
	// its exit status and only fail if the process couldn't start at all.
	return exec.Command("explorer.exe", clean).Start()
}

// RevealPathInExplorer opens the system file manager for entryPath
// (repo-relative, forward slashes) inside repoPath — the "变更"/"文件"
// panels' "在资源管理器中打开" context menu item, which unlike
// OpenInExplorer targets a single file, not a directory. A directory is
// opened directly; a file is opened with its parent folder shown and the
// file itself selected/highlighted (`explorer.exe /select,<path>`).
func (s *RepoService) RevealPathInExplorer(repoPath, entryPath string) error {
	if repoPath == "" || entryPath == "" {
		return nil
	}
	abs, isDir, err := s.resolveRepoLocalPath(filepath.Join(repoPath, filepath.FromSlash(entryPath)))
	if err != nil {
		return err
	}
	if isDir {
		return exec.Command("explorer.exe", abs).Start()
	}
	return exec.Command("explorer.exe", "/select,"+abs).Start()
}

// resolveRepoLocalDir validates that dir is an existing local directory
// that lies within (or is) one of the registered repositories, and
// returns its cleaned absolute form. UNC paths, non-existent paths,
// files, and paths outside every registered repo are rejected.
func (s *RepoService) resolveRepoLocalDir(dir string) (string, error) {
	abs, isDir, err := s.resolveRepoLocalPath(dir)
	if err != nil {
		return "", err
	}
	if !isDir {
		return "", i18n.New("service.explorer.not_a_dir")
	}
	return abs, nil
}

// resolveRepoLocalPath validates that path is an existing local file or
// directory lying within (or equal to) one of the registered
// repositories, and returns its cleaned absolute form plus whether it is
// a directory. UNC paths, non-existent paths, and paths outside every
// registered repo are rejected. Shared by resolveRepoLocalDir
// (directory-only callers like OpenInExplorer) and RevealPathInExplorer
// (files and directories both).
func (s *RepoService) resolveRepoLocalPath(path string) (abs string, isDir bool, err error) {
	abs, err = filepath.Abs(filepath.Clean(path))
	if err != nil {
		return "", false, i18n.Newf("service.explorer.invalid_path", err, "")
	}
	if strings.HasPrefix(abs, `\\`) || strings.HasPrefix(abs, `//`) {
		return "", false, i18n.New("service.explorer.unc_unsupported")
	}
	fi, err := os.Stat(abs)
	if err != nil {
		return "", false, i18n.Newf("service.explorer.path_missing", err, "")
	}
	for _, r := range s.state.Repos {
		root, rootErr := filepath.Abs(filepath.Clean(r.Path))
		if rootErr != nil {
			continue
		}
		if pathWithin(root, abs) {
			return abs, fi.IsDir(), nil
		}
	}
	return "", false, i18n.New("service.explorer.outside_repos")
}

// pathWithin reports whether target is root itself or nested under it,
// using a path-separator-aware prefix check (so "/a/bc" is not "within"
// "/a/b").
func pathWithin(root, target string) bool {
	if root == target {
		return true
	}
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// --- 凭据管理 ---
//
// 这些方法直接落在 gitcli 的 DPAPI 加密存储上。保存的凭据由
// credential-helper CLI 模式（见 main.go）在 git 需要认证时静默供给；
// 认证失败时前端会收到 auth:failed 事件并打开输入弹框。

// CredentialInfo 是不含密码的凭据条目视图，供管理弹窗列表使用。
type CredentialInfo = gitcli.CredentialInfo

// ListCredentials 列出已存凭据（永不返回密码本体）。
func (s *RepoService) ListCredentials() ([]CredentialInfo, error) {
	return gitcli.ListCredentialInfos()
}

// SaveCredential 保存（或覆盖）host 的用户名/密码。protocol 为空时
// 默认 https。密码经 DPAPI 加密后落盘。
func (s *RepoService) SaveCredential(protocol, host, username, password string) error {
	if protocol == "" {
		protocol = "https"
	}
	return gitcli.SaveCredential(protocol, host, username, password)
}

// DeleteCredential 删除 host 的已存凭据。
func (s *RepoService) DeleteCredential(protocol, host string) error {
	_, err := gitcli.DeleteCredential(protocol, host)
	return err
}

// --- SSH 密钥管理 ---
//
// 提供只读列出、生成新密钥与读取公钥。私钥永远不进入前端。

// SSHKeyInfo 是 ~/.ssh 下一个密钥对的信息（基于 .pub 文件解析）。
type SSHKeyInfo struct {
	Name       string `json:"name"`           // 文件名（不含扩展名），如 id_ed25519
	Type       string `json:"type"`           // ssh-ed25519 / ssh-rsa ...
	Comment    string `json:"comment"`        // 生成时填的备注（通常是邮箱）
	HasPrivate bool   `json:"hasPrivate"`     // 同名私钥文件是否存在
	Path       string `json:"path,omitempty"` // 公钥完整路径
}

// sshDir 返回用户的 ~/.ssh 目录。
func sshDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssh"), nil
}

// ListSSHKeys 扫描 ~/.ssh/*.pub：每个公钥对应一个密钥对，解析出类型与
// 备注。目录不存在时返回空列表（还没生成过任何密钥）。
func (s *RepoService) ListSSHKeys() ([]SSHKeyInfo, error) {
	dir, err := sshDir()
	if err != nil {
		return nil, err
	}
	matches, err := filepath.Glob(filepath.Join(dir, "*.pub"))
	if err != nil {
		return nil, err
	}
	keys := []SSHKeyInfo{}
	for _, pub := range matches {
		data, err := os.ReadFile(pub)
		if err != nil {
			continue
		}
		fields := strings.Fields(string(data))
		info := SSHKeyInfo{
			Name:       strings.TrimSuffix(filepath.Base(pub), ".pub"),
			Path:       pub,
			HasPrivate: fileExists(strings.TrimSuffix(pub, ".pub")),
		}
		if len(fields) > 0 {
			info.Type = fields[0]
		}
		if len(fields) > 1 {
			info.Comment = strings.Join(fields[2:], " ")
		}
		keys = append(keys, info)
	}
	return keys, nil
}

// ReadSSHPublicKey 返回指定密钥的公钥全文（用于一键复制到
// GitHub/GitLab 的 SSH Keys 设置页）。
func (s *RepoService) ReadSSHPublicKey(name string) (string, error) {
	dir, err := sshDir()
	if err != nil {
		return "", err
	}
	// name 来自列表项，但这里仍按文件名 basename 处理，防路径注入。
	data, err := os.ReadFile(filepath.Join(dir, filepath.Base(name)+".pub"))
	if err != nil {
		return "", i18n.Newf("service.ssh.read_pub_failed", err, "")
	}
	return string(data), nil
}

// GenerateSSHKey 调 ssh-keygen 生成 ed25519 密钥对到 ~/.ssh/<name>。
// comment 通常是邮箱；passphrase 可为空（空 = 无口令）。
// 返回新公钥全文，方便直接复制。name 只允许安全字符。
func (s *RepoService) GenerateSSHKey(name, comment, passphrase string) (string, error) {
	if name == "" {
		name = "id_ed25519_kugit"
	}
	if strings.ContainsAny(name, `/\:`) || strings.HasPrefix(name, ".") {
		return "", i18n.New("service.ssh.name_invalid")
	}
	dir, err := sshDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	keyPath := filepath.Join(dir, name)
	if fileExists(keyPath) {
		return "", i18n.New("service.ssh.key_exists").WithCause(errors.New(name))
	}

	bin, err := findSSHKeygen()
	if err != nil {
		return "", err
	}
	// -N 传口令（空字符串 = 无口令）。exec 直接传参不经 shell，
	// 口令中的特殊字符不会被二次解释。
	out, err := exec.Command(bin, "-t", "ed25519", "-C", comment, "-f", keyPath, "-N", passphrase).CombinedOutput()
	if err != nil {
		return "", i18n.New("service.ssh.keygen_failed").WithCause(errors.New(strings.TrimSpace(string(out))))
	}
	pub, err := os.ReadFile(keyPath + ".pub")
	if err != nil {
		return "", err
	}
	return string(pub), nil
}

// findSSHKeygen 定位 ssh-keygen：优先 PATH；否则按 Git for Windows 的
// 目录布局（git.exe 在 cmd/ 或 mingw64/bin/ 下，ssh-keygen 在
// usr/bin/ 下）从 git 安装根推导。
func findSSHKeygen() (string, error) {
	if bin, err := exec.LookPath("ssh-keygen"); err == nil {
		return bin, nil
	}
	gitPath, err := exec.LookPath("git")
	if err != nil {
		return "", i18n.New("service.ssh.keygen_no_git")
	}
	gitPath, _ = filepath.Abs(gitPath)
	// C:/Program Files/Git/cmd/git.exe -> C:/Program Files/Git
	roots := []string{}
	for p := filepath.Dir(filepath.Dir(gitPath)); p != "" && p != "." && p != string(filepath.Separator); p = filepath.Dir(p) {
		roots = append(roots, p)
		if len(roots) >= 2 {
			break
		}
	}
	for _, root := range roots {
		for _, sub := range []string{"usr\\bin", "mingw64\\bin"} {
			candidate := filepath.Join(root, sub, "ssh-keygen.exe")
			if fileExists(candidate) {
				return candidate, nil
			}
		}
	}
	return "", i18n.New("service.ssh.keygen_not_found")
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// CloneBranchInfo is the clone wizard's step-2 payload: the remote's
// branch list plus which one HEAD points at.
type CloneBranchInfo struct {
	Branches      []string `json:"branches"`
	DefaultBranch string   `json:"defaultBranch"`
}

// ListCloneBranches contacts url without cloning and returns its branches
// (refs/heads) and the default branch (HEAD symref target) so the clone
// wizard can offer branch selection before any data is downloaded.
func (s *RepoService) ListCloneBranches(url string) (*CloneBranchInfo, error) {
	var branches []string
	var def string
	err := s.withAuthRetry(func() error {
		var err error
		branches, def, err = s.runner.ListRemoteBranches(context.Background(), url)
		return err
	})
	if err != nil {
		return nil, err
	}
	if branches == nil {
		branches = []string{}
	}
	return &CloneBranchInfo{Branches: branches, DefaultBranch: def}, nil
}

// CloneRepository clones url into parentDir with the wizard's options,
// then registers the new repo in the list and returns its summary:
//
//   - name: final folder name. Empty = git derives it from the URL
//     (DeriveCloneName, or the newest subdirectory as a last resort).
//   - branch: "" = all branches; otherwise clone only that branch
//     (--branch + --single-branch).
//   - depth: 0 = full history; >0 = shallow clone (--depth N).
//   - recursive: also clone submodules.
//
// Progress streams to "git:progress" with op="clone" - the same uniform
// channel push/pull use. The clone runs from an empty cwd (not a repo
// dir), so the repo watcher never observes intermediate states of the
// half-cloned directory.
//
// Auth failures park inside withAuthRetry until the user answers the
// credential prompt; git removes the destination directory on a failed
// clone, so a re-run starts from a clean slate.
func (s *RepoService) CloneRepository(url, parentDir, name, branch string, depth int, recursive bool, groupID string) (*RepoSummary, error) {
	if s.activeClone.Load() {
		return nil, ErrCloneBusy
	}
	s.activeClone.Store(true)
	defer s.activeClone.Store(false)

	err := s.withAuthRetry(func() error {
		return s.runner.Clone(context.Background(), parentDir, url, name, branch, depth, recursive, func(line string) {
			s.emitProgress("clone", line)
		})
	})
	if err != nil {
		return nil, err
	}

	// Where did the repo land? runner.Clone resolves the same name the
	// user typed, or the URL-derived one when the field was left blank
	// (and errors before cloning when neither works) - so registration
	// simply mirrors that resolution.
	if name == "" {
		name = gitcli.DeriveCloneName(url)
	}
	outcome, err := s.AddRepoToList(filepath.Join(parentDir, name), groupID)
	if err != nil {
		return nil, err
	}
	return outcome.Repo, nil
}

// AddRepoToList validates path is a git repo and registers it in the list.
// A directory without .git is NOT an error: the outcome carries NotGit=true
// + Dir so the frontend can offer `git init`. Only real failures (state IO,
// git execution problems) come back as errors.
func (s *RepoService) AddRepoToList(path, groupID string) (*AddRepoOutcome, error) {
	res, err := s.runner.Run(context.Background(), path, "rev-parse", "--show-toplevel")
	if err != nil {
		return &AddRepoOutcome{NotGit: true, Dir: path}, nil
	}
	root := filepath.FromSlash(strings.TrimSpace(string(res.Stdout)))

	repo := s.state.AddRepo(root, filepath.Base(root), groupID)
	if err := s.saveState(); err != nil {
		return nil, err
	}
	summary := s.summarize(repo)
	return &AddRepoOutcome{Repo: &summary}, nil
}

// RemoveRepoFromList unregisters a repo (does not touch the filesystem).
func (s *RepoService) RemoveRepoFromList(path string) error {
	s.state.RemoveRepo(path)
	return s.saveState()
}

// MoveRepoToGroup reassigns a repo's group (empty groupID = ungrouped).
func (s *RepoService) MoveRepoToGroup(path, groupID string) error {
	s.state.MoveRepoToGroup(path, groupID)
	return s.saveState()
}

// ListRemoteTrackingBranches lists remote-tracking branches (e.g.
// "origin/main") available to track, for the tracking-branch picker.
func (s *RepoService) ListRemoteTrackingBranches(repoPath string) ([]string, error) {
	branches, err := s.runner.ListRemoteTrackingBranches(context.Background(), repoPath)
	if err != nil {
		return nil, err
	}
	if branches == nil {
		branches = []string{}
	}
	return branches, nil
}

// SetTrackingBranch sets the repo's current branch to track remoteBranch and
// returns the refreshed summary.
func (s *RepoService) SetTrackingBranch(repoPath, remoteBranch string) (*RepoSummary, error) {
	if err := s.runner.SetUpstream(context.Background(), repoPath, remoteBranch); err != nil {
		return nil, err
	}
	for _, r := range s.state.Repos {
		if r.Path == repoPath {
			summary := s.summarize(r)
			return &summary, nil
		}
	}
	return nil, fmt.Errorf("repo not registered: %s", repoPath)
}

// --- Branch tree (read-only listing + checkout) ---

// LocalBranchInfo is one local branch, with IsHead marking the current branch
// and Upstream/Ahead/Behind describing its tracking state.
type LocalBranchInfo struct {
	Name     string `json:"name"`
	IsHead   bool   `json:"isHead"`
	Upstream string `json:"upstream"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
	Date     string `json:"date,omitempty"` // 最近提交时间，仅用于排序
}

// BranchList is the local + remote-tracking branches of one repo, for the
// branch tree panel.
type BranchList struct {
	Local  []LocalBranchInfo `json:"local"`
	Remote []string          `json:"remote"`
}

// ListBranches returns local and remote-tracking branches for repoPath.
func (s *RepoService) ListBranches(repoPath string) (*BranchList, error) {
	local, err := s.runner.ListLocalBranches(context.Background(), repoPath)
	if err != nil {
		return nil, err
	}
	remote, err := s.runner.ListRemoteTrackingBranches(context.Background(), repoPath)
	if err != nil {
		return nil, err
	}

	list := &BranchList{Local: make([]LocalBranchInfo, 0, len(local)), Remote: remote}
	for _, b := range local {
		list.Local = append(list.Local, LocalBranchInfo{
			Name:     b.Name,
			IsHead:   b.IsHead,
			Upstream: b.Upstream,
			Ahead:    b.Ahead,
			Behind:   b.Behind,
			Date:     b.Date,
		})
	}
	if list.Remote == nil {
		list.Remote = []string{}
	}
	return list, nil
}

// Checkout switches repoPath's working tree to branch and returns the
// refreshed repo summary (updated branch/ahead-behind for the status bar and
// repo tree).
func (s *RepoService) Checkout(repoPath, branch string) (*RepoSummary, error) {
	if err := s.runner.Checkout(context.Background(), repoPath, branch); err != nil {
		return nil, err
	}
	return s.summaryForRepo(repoPath), nil
}

// CheckoutRemote creates and switches to a local tracking branch for the given
// remote-tracking branch (e.g. "origin/main"), then returns the refreshed repo
// summary.
func (s *RepoService) CheckoutRemote(repoPath, remoteBranch string) (*RepoSummary, error) {
	if err := s.runner.CheckoutRemote(context.Background(), repoPath, remoteBranch); err != nil {
		return nil, err
	}
	return s.summaryForRepo(repoPath), nil
}

// summaryForRepo returns a live summary for repoPath, falling back to an ad-hoc
// repo entry when it isn't registered in the list (e.g. opened ad hoc).
func (s *RepoService) summaryForRepo(repoPath string) *RepoSummary {
	for _, r := range s.state.Repos {
		if r.Path == repoPath {
			summary := s.summarize(r)
			return &summary
		}
	}
	summary := s.summarize(appstate.Repo{Path: repoPath, Name: filepath.Base(repoPath)})
	return &summary
}

// Merge merges branch into the current branch. The frontend should confirm
// with the user first and, on success, refresh the branch list and repo status.
func (s *RepoService) Merge(repoPath, branch string) error {
	return s.runner.Merge(context.Background(), repoPath, branch)
}

// AbortMerge aborts an in-progress merge (`git merge --abort`) and returns
// a refreshed RepoSummary so the UI can immediately drop the "merging"
// state and show the pre-merge branch.
func (s *RepoService) AbortMerge(repoPath string) (*RepoSummary, error) {
	if err := s.runner.AbortMerge(context.Background(), repoPath); err != nil {
		return nil, err
	}
	return s.summaryForRepo(repoPath), nil
}

// MergeCommitMessage returns the .git/MERGE_MSG git prepared for the
// in-progress merge, so the commit dialog can prefill it; empty string
// when no merge is in progress.
func (s *RepoService) MergeCommitMessage(repoPath string) (string, error) {
	return s.runner.MergeCommitMessage(context.Background(), repoPath)
}

// RevertCommit creates a new commit undoing the changes sha introduced
// (`git revert --no-edit`). The frontend should confirm with the user
// first and refresh on success.
func (s *RepoService) RevertCommit(repoPath, sha string) error {
	return s.runner.Revert(context.Background(), repoPath, sha)
}

// ResetToCommit moves the current branch to sha. mode is "soft" (move HEAD
// only), "mixed" (also unstage) or "hard" (also reset the worktree —
// destructive; the frontend must confirm). Returns the refreshed summary
// since HEAD (and thus ahead/behind) changed.
func (s *RepoService) ResetToCommit(repoPath, sha, mode string) (*RepoSummary, error) {
	if err := s.runner.Reset(context.Background(), repoPath, sha, mode); err != nil {
		return nil, err
	}
	return s.summaryForRepo(repoPath), nil
}

// CherryPick applies the changes sha introduced as a new commit on the
// current branch. The frontend should confirm with the user first.
func (s *RepoService) CherryPick(repoPath, sha string) error {
	return s.runner.CherryPick(context.Background(), repoPath, sha)
}

// AmendLastCommit rewrites the last commit, folding in staged changes and
// replacing the message when non-empty (kept otherwise). Returns the new
// HEAD sha.
func (s *RepoService) AmendLastCommit(repoPath, message string) (string, error) {
	return s.runner.Amend(context.Background(), repoPath, message)
}

// Rebase replays the current branch's commits onto ref. Conflicts surface
// as an error carrying git's message; the user can resolve and continue
// (ContinueRebase) or abort (AbortRebase).
func (s *RepoService) Rebase(repoPath, ref string) error {
	return s.runner.Rebase(context.Background(), repoPath, ref)
}

// AbortRebase cancels an in-progress rebase, returning the branch to its
// pre-rebase state.
func (s *RepoService) AbortRebase(repoPath string) error {
	return s.runner.AbortRebase(context.Background(), repoPath)
}

// ContinueRebase resumes an in-progress rebase after conflicts were
// resolved and staged.
func (s *RepoService) ContinueRebase(repoPath string) error {
	return s.runner.ContinueRebase(context.Background(), repoPath)
}

// --- 冲突解决 ---

// ResolveConflictOurs ends the conflict on path taking our (current
// branch) side, staging the result.
func (s *RepoService) ResolveConflictOurs(repoPath, path string) error {
	return s.runner.ResolveConflictOurs(context.Background(), repoPath, path)
}

// ResolveConflictTheirs ends the conflict on path taking their (merged)
// side, staging the result.
func (s *RepoService) ResolveConflictTheirs(repoPath, path string) error {
	return s.runner.ResolveConflictTheirs(context.Background(), repoPath, path)
}

// OpenMergeTool launches a merge tool for conflicted files and waits for
// the user to finish resolving in the external GUI (git runs merge tools
// with --wait). Returns a user-facing summary: which tool ran, or that
// nothing needed merging. Tool selection: the user's own merge.tool
// config wins; otherwise a well-known GUI tool is auto-detected and
// injected per-command (no config files are written); a clear error is
// returned if neither exists. See gitcli.Runner.OpenMergeTool.
func (s *RepoService) OpenMergeTool(repoPath string) (string, error) {
	return s.runner.OpenMergeTool(context.Background(), repoPath)
}

// GetMergeToolConfig returns the effective external merge-tool config and
// the tools detected on this machine, for the Tools-menu settings dialog.
func (s *RepoService) GetMergeToolConfig(repoPath string) (gitcli.MergeToolInfo, error) {
	return s.runner.GetMergeToolConfig(context.Background(), repoPath)
}

// SetMergeToolConfig persists the external merge-tool choice to the git
// global config; an empty tool clears it, returning to auto-detection.
func (s *RepoService) SetMergeToolConfig(repoPath, tool, path string) error {
	return s.runner.SetMergeToolConfig(context.Background(), repoPath, tool, path)
}

// ReadConflictFile returns the conflicted file's worktree content (with
// <<<<<<< / ======= / >>>>>>> markers) for the built-in conflict resolver.
// Non-UTF-8 / binary / symlink conflicts return an error steering the user
// to an external merge tool instead of corrupting the file.
func (s *RepoService) ReadConflictFile(repoPath, path string) (string, error) {
	return s.runner.ReadConflictFile(context.Background(), repoPath, path)
}

// ReadWorkingFile returns path's current working-tree content, for the
// file history dialog's "内容" tab — the fallback for files git
// blame/log can't describe yet (e.g. a brand-new file with zero commits).
func (s *RepoService) ReadWorkingFile(repoPath, path string) (string, error) {
	return s.runner.ReadWorkingFile(context.Background(), repoPath, path)
}

// ResolveConflictContent writes the resolved content back to the working
// tree file and stages it, marking the conflict resolved.
func (s *RepoService) ResolveConflictContent(repoPath, path, content string) error {
	return s.runner.ResolveConflictContent(context.Background(), repoPath, path, content)
}

// --- 文件历史 / Blame ---

// FileHistory returns the commit history of path (following renames).
func (s *RepoService) FileHistory(repoPath, path string) ([]gitcli.FileHistoryEntry, error) {
	return s.runner.FileHistory(context.Background(), repoPath, path)
}

// Blame annotates each line of path with the commit that last changed it.
func (s *RepoService) Blame(repoPath, path string) ([]gitcli.BlameLine, error) {
	return s.runner.Blame(context.Background(), repoPath, path)
}

// --- 撤销 ---

// ListReflog returns recent HEAD reflog entries (undo source).
func (s *RepoService) ListReflog(repoPath string) ([]gitcli.ReflogEntry, error) {
	return s.runner.ListReflog(context.Background(), repoPath)
}

// UndoLastOperation resets HEAD to HEAD@{1} (hard). Destructive; the
// frontend must confirm. Returns the entry restored to.
func (s *RepoService) UndoLastOperation(repoPath string) (gitcli.ReflogEntry, error) {
	return s.runner.UndoLastOperation(context.Background(), repoPath)
}

// --- Worktree ---

// ListWorktrees returns the repo's working trees.
func (s *RepoService) ListWorktrees(repoPath string) ([]gitcli.Worktree, error) {
	return s.runner.ListWorktrees(context.Background(), repoPath)
}

// AddWorktree creates a working tree at path checking out ref.
func (s *RepoService) AddWorktree(repoPath, path, ref string) error {
	return s.runner.AddWorktree(context.Background(), repoPath, path, ref)
}

// RemoveWorktree deletes the working tree at path.
func (s *RepoService) RemoveWorktree(repoPath, path string) error {
	return s.runner.RemoveWorktree(context.Background(), repoPath, path)
}

// --- Submodules ---

// UpdateSubmodules initializes (when needed) and updates submodules to
// the commits recorded by the superproject. subPaths empty = all declared
// submodules. Network fetches go through withAuthRetry.
func (s *RepoService) UpdateSubmodules(repoPath string, subPaths []string) error {
	return s.withAuthRetry(func() error {
		return s.runner.UpdateSubmodules(context.Background(), repoPath, subPaths)
	})
}

// AddSubmodule clones url into subPath ("" = derive from the URL) and
// registers it in .gitmodules. Network clone goes through withAuthRetry.
func (s *RepoService) AddSubmodule(repoPath, url, subPath string) error {
	return s.withAuthRetry(func() error {
		return s.runner.AddSubmodule(context.Background(), repoPath, url, subPath)
	})
}

// --- .gitignore ---

// ReadGitignore returns the repo's .gitignore content ("" when absent).
func (s *RepoService) ReadGitignore(repoPath string) (string, error) {
	return s.runner.ReadGitignore(context.Background(), repoPath)
}

// WriteGitignore replaces the repo's .gitignore with content.
func (s *RepoService) WriteGitignore(repoPath, content string) error {
	return s.runner.WriteGitignore(context.Background(), repoPath, content)
}

// AddToGitignore appends one pattern to the repo's .gitignore.
func (s *RepoService) AddToGitignore(repoPath, pattern string) error {
	return s.runner.AddToGitignore(context.Background(), repoPath, pattern)
}

// --- Stash ---

// ListStash returns the stash entries (newest first) for repoPath.
func (s *RepoService) ListStash(repoPath string) ([]gitcli.StashEntry, error) {
	return s.runner.ListStash(context.Background(), repoPath)
}

// StashPush saves the working tree + index into a new stash entry. An empty
// message lets git generate its default "WIP on <branch>" subject.
// includeUntracked also stashes untracked files (git's own default leaves
// them out).
func (s *RepoService) StashPush(repoPath, message string, includeUntracked bool) error {
	return s.runner.StashPush(context.Background(), repoPath, message, includeUntracked)
}

// StashApply restores stash entry `index` but keeps it in the list.
func (s *RepoService) StashApply(repoPath string, index int) error {
	return s.runner.StashApply(context.Background(), repoPath, index)
}

// StashPop restores stash entry `index` and drops it from the list.
func (s *RepoService) StashPop(repoPath string, index int) error {
	return s.runner.StashPop(context.Background(), repoPath, index)
}

// StashDrop discards stash entry `index` without touching the working tree.
func (s *RepoService) StashDrop(repoPath string, index int) error {
	return s.runner.StashDrop(context.Background(), repoPath, index)
}

// SetUpstreamToRemote configures branch to track remoteBranch, then returns the
// refreshed branch list so the UI can immediately reflect the new upstream.
func (s *RepoService) SetUpstreamToRemote(repoPath, branch, remoteBranch string) (*BranchList, error) {
	if err := s.runner.SetUpstreamTo(context.Background(), repoPath, branch, remoteBranch); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// UnsetUpstreamRemote removes branch's tracking configuration, then returns the
// refreshed branch list.
func (s *RepoService) UnsetUpstreamRemote(repoPath, branch string) (*BranchList, error) {
	if err := s.runner.UnsetUpstream(context.Background(), repoPath, branch); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// --- Staging / commit ---

// Stage adds paths to the index. Empty paths stages everything ("全部暂存").
func (s *RepoService) Stage(repoPath string, paths []string) error {
	return s.runner.Stage(context.Background(), repoPath, paths)
}

// Unstage removes paths from the index, keeping working-tree contents.
// Empty paths unstages everything ("全部取消暂存").
func (s *RepoService) Unstage(repoPath string, paths []string) error {
	return s.runner.Unstage(context.Background(), repoPath, paths)
}

// DiscardChanges reverts tracked paths' working-tree contents back to the
// index, permanently discarding unstaged modifications. Frontend must
// confirm with the user before calling this — it is not reversible.
func (s *RepoService) DiscardChanges(repoPath string, paths []string) error {
	return s.runner.DiscardChanges(context.Background(), repoPath, paths)
}

// CleanUntracked permanently deletes untracked files from the working tree.
// Frontend must confirm with the user before calling this — it is not
// reversible.
func (s *RepoService) CleanUntracked(repoPath string, paths []string) error {
	return s.runner.CleanUntracked(context.Background(), repoPath, paths)
}

// Commit creates a commit from the currently staged changes and returns the
// new commit's SHA.
func (s *RepoService) Commit(repoPath, message string) (string, error) {
	return s.runner.Commit(context.Background(), repoPath, message)
}

// --- Live refresh (fsnotify + status polling) ---

// WatchRepo switches the backend's change detection to repoPath, stopping
// any previous one. Pass "" to stop watching without starting a new one
// (e.g. when no repo is active). Changes are pushed to the frontend as a
// "repo:changed" Wails event carrying the repo path.
//
// Two detectors run side by side:
//   - fsnotify on .git control files (HEAD, index, refs) reacts to git
//     *operations* — ours or an external CLI's — within ~400ms;
//   - the status poller (startStatusPoll) re-runs `git status` every
//     statusPollInterval and catches working-tree edits from external
//     editors, which never touch .git and are therefore invisible to
//     fsnotify.
//
// The whole stop-then-start sequence runs under s.mu: if stop/start were
// split into two critical sections, two concurrent WatchRepo calls could
// interleave (A-stop, B-stop, A-start, B-start) so A's stop handle gets
// overwritten by B's and A's watcher goroutine + fsnotify handle would
// leak until process exit. Wails v2 dispatches each binding call on its
// own goroutine (see the mu field comment), so the lock makes that
// concurrency safe explicitly. Holding the mutex across stop() is fine:
// it waits at most one 400ms debounce period plus a prompt poller cancel.
func (s *RepoService) WatchRepo(repoPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopWatch != nil {
		s.stopWatch()
		s.stopWatch = nil
	}
	if repoPath == "" {
		return nil
	}
	stopFs, err := watcher.Watch(repoPath, func(path string) {
		s.emitAsync("repo:changed", path)
	})
	if err != nil {
		return err
	}
	stopPoll := s.startStatusPoll(repoPath)
	// One handle stops both detectors, so a later switch can never orphan
	// the previous repo's poller goroutine.
	s.stopWatch = func() {
		stopFs()
		stopPoll()
	}
	return nil
}

// startStatusPoll periodically fingerprints the repo and emits
// "repo:changed" when it changes. The fingerprint hashes two probes:
//
//   - `git status --porcelain=v2 --branch --ahead-behind --untracked-files=all -z`
//     — the exact command Status() runs (keep the args in sync), so any change in the
//     panel's *file list* (staged/unstaged/untracked states, branch,
//     ahead/behind) flips it;
//   - `git diff -U0 HEAD` — the working-tree-plus-index content versus
//     HEAD. Status output alone is blind to re-edits of files that are
//     already dirty: their status line is identical before and after, only
//     the content (and thus the diff view) moves.
//
// Echo suppression: user-initiated operations (stage/commit/checkout/…)
// change the fingerprint too, but the frontend already refreshes
// explicitly when their RPC resolves (the 800ms guard in App.tsx does the
// same for the fsnotify path). recentUserOp swallows the poller's delayed
// echo, so a user action still costs exactly one refresh.
func (s *RepoService) startStatusPoll(repoPath string) (stop func()) {
	if s.ctx == nil {
		// Startup never ran (unit tests): no app-lifetime context to
		// anchor cancellation to, and emitAsync would drop every event.
		return func() {}
	}
	ctx, cancel := context.WithCancel(s.ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		var last string
		haveBase := false
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(s.statusPollInterval):
			}
			// Minimized: nobody can see the panel; save the subprocess.
			if s.windowIsMinimised() {
				continue
			}
			res, err := s.runner.Run(ctx, repoPath,
				"status", "--porcelain=v2", "--branch", "--ahead-behind", "--untracked-files=all", "-z")
			if err != nil {
				// Repo busy (index.lock), path gone, or git hiccuped:
				// retry on the next tick instead of guessing.
				continue
			}
			// Content probe. On a repo with an unborn HEAD (fresh init,
			// no commits yet) `git diff HEAD` fails; the status output
			// alone fingerprints such repos fine, so skip the component.
			diffOut := []byte(nil)
			if diffRes, derr := s.runner.Run(ctx, repoPath,
				"diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "HEAD", "--"); derr == nil {
				diffOut = diffRes.Stdout
			}
			h := sha256.New()
			h.Write(res.Stdout)
			h.Write([]byte{0}) // separator: status output is not length-prefixed
			h.Write(diffOut)
			fp := string(h.Sum(nil))
			if !haveBase {
				// The first successful probe only establishes the
				// baseline: switching repos already triggered a full
				// UI load, so nothing has "changed" yet.
				last, haveBase = fp, true
				continue
			}
			if fp == last {
				continue
			}
			last = fp
			if s.recentUserOp(repoPath) {
				// Echo of our own mutation; the frontend refreshed when
				// the RPC resolved. Swallow it — with the new baseline
				// already recorded, the echo is dropped exactly once.
				continue
			}
			s.emitAsync("repo:changed", repoPath)
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

// recentUserOp reports whether a user-initiated git command completed on
// repoPath within one poll interval (plus margin): the window in which
// the poller's next tick would attribute a fingerprint change to that
// operation. External edits have no recent user op on record and always
// pass through; the residual blind spot — an external edit landing
// within ~2.5s after one of our own actions — surfaces on the next
// fingerprint change or a manual refresh.
func (s *RepoService) recentUserOp(repoPath string) bool {
	s.userOpMu.Lock()
	defer s.userOpMu.Unlock()
	return s.userOpDir == repoPath &&
		time.Since(s.userOpDoneAt) < s.statusPollInterval+userOpEchoMargin
}

// --- Branch mutations ---

// CreateBranch creates a new local branch from startPoint (empty = HEAD) and
// returns the refreshed branch list.
func (s *RepoService) CreateBranch(repoPath, name, startPoint string) (*BranchList, error) {
	if err := s.runner.CreateBranch(context.Background(), repoPath, name, startPoint); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// DeleteBranch deletes a local branch and returns the refreshed branch list.
// force=false uses git's safe delete, which refuses on unmerged commits
// (surfaced as gitcli.ErrorBranchNotMerged so the frontend can offer a
// force-delete follow-up).
func (s *RepoService) DeleteBranch(repoPath, name string, force bool) (*BranchList, error) {
	if err := s.runner.DeleteBranch(context.Background(), repoPath, name, force); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// DeleteRemoteBranch deletes a remote branch entry from the branch tree.
// fromServer=false removes only the local remote-tracking ref (`git branch
// -Dr`), which the next fetch restores if the branch still exists on the
// server. fromServer=true deletes the branch on the remote server itself
// (`git push --delete`), which also drops the local tracking ref. Returns
// the refreshed branch list.
func (s *RepoService) DeleteRemoteBranch(repoPath, remote, branch string, fromServer bool) (*BranchList, error) {
	if fromServer {
		if err := s.withAuthRetry(func() error {
			return s.runner.DeleteRemoteBranchOnServer(context.Background(), repoPath, remote, branch, func(line string) { s.emitProgress("push", line) })
		}); err != nil {
			return nil, err
		}
	} else if err := s.runner.DeleteRemoteTrackingBranch(context.Background(), repoPath, remote, branch); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// RenameBranch renames a local branch and returns the refreshed branch list.
func (s *RepoService) RenameBranch(repoPath, oldName, newName string) (*BranchList, error) {
	if err := s.runner.RenameBranch(context.Background(), repoPath, oldName, newName); err != nil {
		return nil, err
	}
	return s.ListBranches(repoPath)
}

// --- Push / pull / fetch (progress streamed via the "git:progress" event) ---

// ProgressEvent is emitted on "git:progress" while a Fetch/Pull/Push is in
// flight, one per line git writes to stderr with --progress.
type ProgressEvent struct {
	Op      string `json:"op"`
	Phase   string `json:"phase,omitempty"`
	Percent int    `json:"percent"` // -1 when the line didn't carry a parseable percentage
	Raw     string `json:"raw"`
}

func (s *RepoService) emitProgress(op, line string) {
	if s.ctx == nil {
		return
	}
	evt := ProgressEvent{Op: op, Raw: line, Percent: -1}
	if phase, percent, ok := gitcli.ParseProgressLine(line); ok {
		evt.Phase = phase
		evt.Percent = percent
	}
	s.emitAsyncDroppable("git:progress", evt)
}

// Fetch runs `git fetch --all --progress`, streaming progress as "git:progress" events.
func (s *RepoService) Fetch(repoPath string) error {
	return s.withAuthRetry(func() error {
		return s.runner.Fetch(context.Background(), repoPath, func(line string) { s.emitProgress("fetch", line) })
	})
}

// FetchRemote runs `git fetch <remote> --progress` for one specific remote.
func (s *RepoService) FetchRemote(repoPath, remote string) error {
	return s.withAuthRetry(func() error {
		return s.runner.FetchRemote(context.Background(), repoPath, remote, func(line string) { s.emitProgress("fetch", line) })
	})
}

// Pull runs `git pull --progress` against the current branch's upstream.
func (s *RepoService) Pull(repoPath string) error {
	return s.withAuthRetry(func() error {
		return s.runner.Pull(context.Background(), repoPath, func(line string) { s.emitProgress("pull", line) })
	})
}

// PullBranch runs `git pull <remote> <branch> --progress`, fetching the given
// remote branch and merging it into the current branch.
func (s *RepoService) PullBranch(repoPath, remote, branch string) error {
	return s.withAuthRetry(func() error {
		return s.runner.PullBranch(context.Background(), repoPath, remote, branch, func(line string) { s.emitProgress("pull", line) })
	})
}

// PullTrackingBranch fast-forwards the given local branch to its remote
// tracking branch (fetch with a refspec). Git only allows this for branches
// that are NOT checked out and only as a fast-forward — the current branch
// must use Pull instead.
func (s *RepoService) PullTrackingBranch(repoPath, remote, localBranch, remoteBranch string) error {
	return s.withAuthRetry(func() error {
		return s.runner.PullTrackingBranch(context.Background(), repoPath, remote, remoteBranch, localBranch, func(line string) { s.emitProgress("fetch", line) })
	})
}

// Push runs `git push --progress` for the current branch to its upstream.
// Before the superproject push runs, submodules whose gitlink changes and
// are not on their own remote yet get the containing branch pushed there
// first (git's --recurse-submodules=on-demand behaviour).
func (s *RepoService) Push(repoPath string) error {
	return s.withAuthRetry(func() error {
		// on-demand 式子模块处理：本次推送若改变了子模块指针，先把对应提交
		// 自动推到子模块自己的远端，再推父仓库，避免远端拉不到子模块提交。
		if err := s.runner.PushSubmodulesOnDemand(context.Background(), repoPath, "HEAD", "@{u}", func(line string) { s.emitProgress("push", line) }); err != nil {
			return err
		}
		return s.runner.Push(context.Background(), repoPath, func(line string) { s.emitProgress("push", line) })
	})
}

// PushBranch runs `git push <remote> <refspec> --progress`, pushing the
// given refspec ("local[:remote]"; the remote side defaults to the local
// name) to the chosen remote. Before the superproject push runs,
// submodules whose gitlink changes and are not on their own remote yet
// get the containing branch pushed there first (git's
// --recurse-submodules=on-demand behaviour). Streaming progress is
// emitted on "git:progress" with op="push", the same channel the
// toolbar's "Push" button uses, so a single uniform progress event source
// feeds the status bar and the output drawer.
func (s *RepoService) PushBranch(repoPath, remote, refspec string) error {
	return s.withAuthRetry(func() error {
		// 解析 refspec 得到本地与远端分支名，推断子模块 gitlink 的对比基线；
		// 远端分支尚不存在时 ls-tree 失败，按“全部 gitlink 均待校验”兜底。
		head, remoteBranch, found := strings.Cut(refspec, ":")
		if !found || remoteBranch == "" {
			remoteBranch = head
		}
		if err := s.runner.PushSubmodulesOnDemand(context.Background(), repoPath, head, remote+"/"+remoteBranch, func(line string) { s.emitProgress("push", line) }); err != nil {
			return err
		}
		return s.runner.PushBranch(context.Background(), repoPath, remote, refspec, func(line string) { s.emitProgress("push", line) })
	})
}

// --- Tag management ---

// TagInfo is the service-side view of a tag (lifted from gitcli.Tag so the
// generated TS model lives under the service namespace).
type TagInfo struct {
	Name   string `json:"name"`
	SHA    string `json:"sha"`
	Type   string `json:"type"`
	Tagger string `json:"tagger,omitempty"`
	Date   string `json:"date,omitempty"` // 创建时间，仅用于排序
}

// ListTags returns all tags in repoPath.
func (s *RepoService) ListTags(repoPath string) ([]TagInfo, error) {
	tags, err := s.runner.ListTags(context.Background(), repoPath)
	if err != nil {
		return nil, err
	}
	out := make([]TagInfo, 0, len(tags))
	for _, t := range tags {
		out = append(out, TagInfo{Name: t.Name, SHA: t.SHA, Type: t.Type, Tagger: t.Tagger, Date: t.Date})
	}
	return out, nil
}

// CreateTag creates a tag at target (defaults to HEAD when empty). A
// non-empty message produces an annotated tag, otherwise a lightweight one.
// Returns the refreshed tag list so the UI can update immediately.
func (s *RepoService) CreateTag(repoPath, name, target, message string) ([]TagInfo, error) {
	if err := s.runner.CreateTag(context.Background(), repoPath, name, target, message); err != nil {
		return nil, err
	}
	return s.ListTags(repoPath)
}

// DeleteTag removes a local tag and returns the refreshed tag list.
func (s *RepoService) DeleteTag(repoPath, name string) ([]TagInfo, error) {
	if err := s.runner.DeleteTag(context.Background(), repoPath, name); err != nil {
		return nil, err
	}
	return s.ListTags(repoPath)
}

// PushTag pushes one tag to the named remote.
func (s *RepoService) PushTag(repoPath, remote, name string) error {
	return s.withAuthRetry(func() error {
		return s.runner.PushTag(context.Background(), repoPath, remote, name, func(line string) { s.emitProgress("push", line) })
	})
}

// DeleteRemoteTag deletes one tag on the named remote server. The local tag is
// kept.
func (s *RepoService) DeleteRemoteTag(repoPath, remote, name string) error {
	return s.withAuthRetry(func() error {
		return s.runner.DeleteRemoteTag(context.Background(), repoPath, remote, name, func(line string) { s.emitProgress("push", line) })
	})
}

// FetchTagsResult is the outcome of FetchTags: the refreshed tag list and the
// names of local tags that were left untouched because the remote has a tag
// with the same name pointing to a different object.
type FetchTagsResult struct {
	Tags     []TagInfo `json:"tags"`
	Rejected []string  `json:"rejected"`
}

// FetchTags downloads all tags from every remote. With force, remote tags
// replace local tags of the same name; without it, such conflicting tags are
// reported in Rejected and kept as they are.
func (s *RepoService) FetchTags(repoPath string, force bool) (*FetchTagsResult, error) {
	var rejected []string
	err := s.withAuthRetry(func() error {
		var fetchErr error
		rejected, fetchErr = s.runner.FetchTags(context.Background(), repoPath, force, func(line string) { s.emitProgress("fetch", line) })
		return fetchErr
	})
	if err != nil {
		return nil, err
	}
	tags, err := s.ListTags(repoPath)
	if err != nil {
		return nil, err
	}
	if rejected == nil {
		rejected = []string{}
	}
	return &FetchTagsResult{Tags: tags, Rejected: rejected}, nil
}

// PushAllTags pushes every local tag to the named remote.
func (s *RepoService) PushAllTags(repoPath, remote string) error {
	return s.withAuthRetry(func() error {
		return s.runner.PushAllTags(context.Background(), repoPath, remote, func(line string) { s.emitProgress("push", line) })
	})
}

// --- Remote management ---

// ListRemotes lists configured remotes with their fetch/push URLs.
func (s *RepoService) ListRemotes(repoPath string) ([]gitcli.Remote, error) {
	remotes, err := s.runner.ListRemotes(context.Background(), repoPath)
	if err != nil {
		return nil, err
	}
	if remotes == nil {
		remotes = []gitcli.Remote{}
	}
	return remotes, nil
}

// AddRemote adds a new remote and returns the refreshed remote list.
func (s *RepoService) AddRemote(repoPath, name, url string) ([]gitcli.Remote, error) {
	if err := s.runner.AddRemote(context.Background(), repoPath, name, url); err != nil {
		return nil, err
	}
	return s.ListRemotes(repoPath)
}

// RemoveRemote removes a remote and returns the refreshed remote list.
func (s *RepoService) RemoveRemote(repoPath, name string) ([]gitcli.Remote, error) {
	if err := s.runner.RemoveRemote(context.Background(), repoPath, name); err != nil {
		return nil, err
	}
	return s.ListRemotes(repoPath)
}

// --- Commit graph (virtualized — topology and rich metadata are
// fetched separately so the frontend can virtualize the row list and only
// pay for metadata within the visible viewport) ---

// defaultLogWindow bounds the first, eager commit-graph load; the frontend
// grows maxCount and re-requests LogTopology as the user scrolls toward the
// bottom of the loaded window ("load more" pagination).
const defaultLogWindow = 300

// LogTopology returns the commit graph's lane layout (topology + lane
// assignment only, no author/date/subject) for the most recent maxCount
// commits reachable from any ref. maxCount <= 0 uses defaultLogWindow.
//
// Deliberately cheap even for a large maxCount: it's just SHA strings and
// small ints, no per-commit metadata fetch. The lane layout is always
// recomputed for the full requested window rather than incrementally
// patched — simpler and safer than retroactively rewriting already-sent
// rows' edges, and `graph.Layout` is fast enough (see BenchmarkLayout) that
// recomputing a 10k-50k row window stays well within an interactive budget.
func (s *RepoService) LogTopology(repoPath string, maxCount int) ([]graph.Row, error) {
	if maxCount <= 0 {
		maxCount = defaultLogWindow
	}
	nodes, err := s.runner.RevListTopology(context.Background(), repoPath, maxCount)
	if err != nil {
		return nil, err
	}

	graphNodes := make([]graph.CommitNode, len(nodes))
	for i, n := range nodes {
		graphNodes[i] = graph.CommitNode{SHA: n.SHA, Parents: n.Parents}
	}
	return graph.Layout(graphNodes), nil
}

// ListRefDecorations returns every branch/tag pointing at a commit, for the
// commit graph's per-row labels. Single git call, refs only.
func (s *RepoService) ListRefDecorations(repoPath string) ([]gitcli.Decoration, error) {
	return s.runner.ListDecorations(context.Background(), repoPath)
}

// SearchCommits returns the SHAs of commits whose message or author contains
// query (case-insensitive, plain text), searched over the whole history.
func (s *RepoService) SearchCommits(repoPath, query string) ([]string, error) {
	return s.runner.SearchCommits(context.Background(), repoPath, query)
}

// CommitsBySHA fetches rich metadata (author/date/subject/body) for exactly
// the given shas, in the given order — call this with only the currently
// visible rows' shas (plus a small overscan) as the user scrolls, not the
// whole loaded window.
func (s *RepoService) CommitsBySHA(repoPath string, shas []string) ([]gitmodel.Commit, error) {
	return s.runner.LogDetails(context.Background(), repoPath, shas)
}

// CommitDetail returns one commit's full metadata plus its changed-file
// stats, for the commit detail panel.
func (s *RepoService) CommitDetail(repoPath, sha string) (*gitmodel.CommitDetail, error) {
	return s.runner.CommitDetail(context.Background(), repoPath, sha)
}
