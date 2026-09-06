package service

import (
	"fmt"
	"os"
	"runtime"
	"sync"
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

// updateMu serialises the lifecycle methods (Check / Download / Apply) so
// the frontend can't double-trigger an update while one is already in
// flight. The actual download progress events are emitted through the
// normal emitQueue under the name "update:progress".
type updateBinding struct {
	cfg UpdaterConfig
	mu  sync.Mutex
}

// InitUpdater wires the updater to this RepoService. Called once from
// main.go after NewRepoService. The indirection exists so we can validate
// or log here later without changing the public surface.
func (s *RepoService) InitUpdater(cfg UpdaterConfig) {
	s.updater = &updateBinding{cfg: cfg}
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
func (s *RepoService) CheckUpdate() (*UpdateCheckResult, error) {
	s.updater.mu.Lock()
	defer s.updater.mu.Unlock()
	res, err := updater.CheckLatest(s.ctx, s.updater.cfg.BaseURL, s.updater.cfg.Version)
	if err != nil {
		return nil, err
	}
	out := &UpdateCheckResult{
		HasUpdate: res.HasUpdate,
		Current:   res.Current,
		Latest:    res.Latest,
	}
	if res.HasUpdate && res.Info != nil {
		out.Info = res.Info
	}
	return out, nil
}

// UpdateProgress is emitted on "update:progress" during a download.
type UpdateProgress struct {
	Written int64 `json:"written"`
	Total   int64 `json:"total"`
}

// DownloadUpdate fetches the binary described by info into the per-user
// update directory (e.g. %APPDATA%\kugit\update), verifying sha256
// before returning the absolute path. Progress events are emitted on
// "update:progress".
func (s *RepoService) DownloadUpdate(info *updater.UpdateInfo) (string, error) {
	if info == nil {
		return "", fmt.Errorf("missing update info")
	}
	s.updater.mu.Lock()
	defer s.updater.mu.Unlock()
	dir, err := updater.UpdateDir()
	if err != nil {
		return "", err
	}
	return updater.DownloadInfo(s.ctx, s.updater.cfg.BaseURL, info, dir, func(written, total int64) {
		s.emitAsync("update:progress", UpdateProgress{Written: written, Total: total})
	})
}

// ApplyUpdate re-verifies the previously-downloaded installer (sha256 +
// Ed25519 signature, straight off disk) and schedules its silent install:
// a detached helper waits ~2s for this process to exit, runs the NSIS
// installer with /S and relaunches the new binary. On success the app is
// therefore shut down here (SetQuitApplication callback, briefly delayed
// so the RPC response reaches the frontend first) and ApplyUpdate returns
// normally. info must be the same metadata that DownloadUpdate was called
// with.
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
	s.updater.mu.Lock()
	defer s.updater.mu.Unlock()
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

// CancelUpdateDownload is a placeholder for future cancellation support.
// Today the download is bound to the request context and exits when the
// frontend navigates away. Wails cancels the context on unmount, so this
// method exists primarily as a stable frontend API surface.
func (s *RepoService) CancelUpdateDownload() error {
	// No-op for now; the context plumbing will use this as a hook later.
	return nil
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
	// We deliberately do not touch s.updater.mu here: heartbeats are
	// independent of download/apply and should not block the user.
	return HeartbeatResult{OK: true}, nil
}
