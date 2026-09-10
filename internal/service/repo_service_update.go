package service

import (
	"fmt"
	"os"
	"runtime"
	"time"

	"kugit/internal/updater"
)

// UpdaterConfig wires the updater to the running RepoService. Version is
// injected from main.go via -ldflags; BaseURL can be overridden by the
// KUGIT_UPDATE_URL environment variable (the default lives in
// internal/updater).
type UpdaterConfig struct {
	Version string
	BaseURL string
}

// updateBinding wires the updater and the authoritative update manager to
// the running RepoService. The manager owns the persisted state row and
// the background download; the binding methods below are thin RPC
// adapters over it.
type updateBinding struct {
	cfg UpdaterConfig
	mgr *updateManager
}

// InitUpdater wires the updater to this RepoService. Called once from
// main.go after NewRepoService. Building the manager also loads the
// persisted update state and runs startup recovery, so a download that
// finished in a previous session shows up as ready right away.
func (s *RepoService) InitUpdater(cfg UpdaterConfig) {
	s.updater = &updateBinding{cfg: cfg, mgr: newUpdateManager(cfg, s.emitAsync)}
}

// UpdateCheckResult mirrors internal/updater.CheckResult but with json
// tags so the frontend can consume it as plain JSON.
type UpdateCheckResult struct {
	HasUpdate bool                `json:"hasUpdate"`
	Current   string              `json:"current"`
	Latest    string              `json:"latest"`
	Info      *updater.UpdateInfo `json:"info,omitempty"`
}

// CheckUpdate queries the publish server for a newer release. Returns
// hasUpdate=false (and no error) when the current build is the latest.
// Info is always populated when the server answered, so the About modal
// can render the latest release's changelog regardless of HasUpdate. A
// successful check also feeds the authoritative state machine: an
// available version moves the row to "checked" and emits
// "update:available" so the status-bar badge lights up.
func (s *RepoService) CheckUpdate() (*UpdateCheckResult, error) {
	if s.updater == nil {
		return nil, fmt.Errorf("updater not initialised")
	}
	res, err := updater.CheckLatest(s.ctx, s.updater.cfg.BaseURL, s.updater.cfg.Version)
	if err != nil {
		// 检查失败是软失败：只把错误返回给手动检查的入口（关于页）展示；
		// 启动静默检查由前端 catch 掉。全局状态不受影响。
		return nil, err
	}
	s.updater.mgr.noteCheck(res)
	out := &UpdateCheckResult{
		HasUpdate: res.HasUpdate,
		Current:   res.Current,
		Latest:    res.Latest,
		Info:      res.Info,
	}
	return out, nil
}

// UpdateProgress is emitted on "update:progress" during a download
// (throttled to one event per 150ms by the manager).
type UpdateProgress struct {
	Written int64 `json:"written"`
	Total   int64 `json:"total"`
}

// DownloadUpdate starts the background download of the installer
// described by info and returns the status row as seen at call time
// (status="downloading"). Progress streams via "update:progress" events;
// the outcome arrives as "update:ready" / "update:failed" /
// "update:cancelled". Calling it while a download is already running is
// an idempotent no-op returning the live snapshot.
func (s *RepoService) DownloadUpdate(info *updater.UpdateInfo) (*UpdateStatus, error) {
	if s.updater == nil {
		return nil, fmt.Errorf("updater not initialised")
	}
	st, err := s.updater.mgr.startDownload(info)
	if err != nil {
		return nil, err
	}
	return &st, nil
}

// GetUpdateStatus returns the authoritative persisted update row. Every
// update UI (badge, modal, About panel) renders from this — never from
// session-local event variables — so state survives modal close and app
// restarts.
func (s *RepoService) GetUpdateStatus() (*UpdateStatus, error) {
	if s.updater == nil {
		return nil, fmt.Errorf("updater not initialised")
	}
	st := s.updater.mgr.snapshot()
	return &st, nil
}

// CancelUpdateDownload aborts an in-flight download and returns the
// resulting row (status back to "checked"). Cancelling is not a failure:
// no "update:failed" event is emitted and the badge returns to blue.
func (s *RepoService) CancelUpdateDownload() (*UpdateStatus, error) {
	if s.updater == nil {
		return nil, fmt.Errorf("updater not initialised")
	}
	st := s.updater.mgr.cancelDownload()
	return &st, nil
}

// ApplyUpdate re-verifies the previously-downloaded installer (sha256 +
// Ed25519 signature, straight off disk) and schedules its silent install:
// a detached helper waits ~2s for this process to exit, runs the NSIS
// installer with /S and relaunches the new binary. On success the app is
// therefore shut down here (SetQuitApplication callback, briefly delayed
// so the RPC response reaches the frontend first) and ApplyUpdate returns
// normally. localPath/info should come from the persisted row
// (GetUpdateStatus) so what gets applied is exactly what was verified.
func (s *RepoService) ApplyUpdate(localPath string, info *updater.UpdateInfo) error {
	if localPath == "" {
		return fmt.Errorf("missing local path")
	}
	if info == nil {
		return fmt.Errorf("missing update info")
	}
	if _, err := os.Stat(localPath); err != nil {
		return err
	}
	if err := updater.Apply(localPath, info); err != nil {
		return err
	}
	if s.quitApplication != nil {
		go func() {
			time.Sleep(600 * time.Millisecond)
			s.quitApplication()
		}()
	}
	return nil
}

// CurrentVersion returns the build-time-injected version string, useful
// for the About modal before a CheckUpdate has completed.
func (s *RepoService) CurrentVersion() string {
	if s.updater == nil {
		return ""
	}
	return s.updater.cfg.Version
}

// UpdateBaseURL returns the resolved publish-server base URL (env
// override applied, fallback to the production hostname). The frontend
// uses this to POST heartbeats directly via fetch.
func (s *RepoService) UpdateBaseURL() string {
	if s.updater == nil {
		return updater.DefaultBaseURL
	}
	if s.updater.cfg.BaseURL == "" {
		return updater.DefaultBaseURL
	}
	return s.updater.cfg.BaseURL
}

// PlatformInfo reports the real OS/arch of the running build so the
// frontend's heartbeat carries accurate values instead of a hardcoded
// "windows/amd64" (which skews telemetry once arm64 / other builds ship).
type PlatformInfo struct {
	OS   string `json:"os"`
	Arch string `json:"arch"`
}

// GetPlatformInfo returns the current OS/arch from the Go build constants
// (native builds always report the real host platform).
func (s *RepoService) GetPlatformInfo() PlatformInfo {
	return PlatformInfo{OS: runtime.GOOS, Arch: runtime.GOARCH}
}

// Heartbeat is the lightweight presence ping the frontend sends every
// 60s. We don't enforce a counter here — the publish server aggregates.
// We do extract the version so server-side dashboards can split by
// release.
type Heartbeat struct {
	InstanceID string `json:"instanceId"`
	OS         string `json:"os"`
	Arch       string `json:"arch"`
	Version    string `json:"version"`
}

// HeartbeatResult is returned from SendHeartbeat so the client can show
// the running user count (or just an ack). The frontend doesn't have to
// read it, but it's nice to have.
type HeartbeatResult struct {
	OK bool `json:"ok"`
}

// SendHeartbeat is a client-side stub: the actual POST to the publish
// server is performed from the frontend (telemetryStore.ts) so it can
// attach a proper User-Agent, retry on its own cadence, and not block
// any UI interaction. This binding exists so the frontend has a
// backend-side fallback (e.g. server-down probing in dev tools) and to
// keep the symmetric pattern with the other update APIs.
func (s *RepoService) SendHeartbeat(payload Heartbeat) (HeartbeatResult, error) {
	// Heartbeat 与下载/安装彼此独立，不触碰状态机。
	return HeartbeatResult{OK: true}, nil
}
