package service

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"kugit/internal/updater"
)

// Update lifecycle states, persisted as the "status" field of state.json.
// They mirror the reference state machine:
//
//	checked ──下载──▶ ready ──安装──▶ (重启进入新版本)
//	   │  ▲              │
//	   │  └──取消下载────┘
//	   └──下载失败──▶ failed ──重试──▶ (回到下载)
const (
	StatusIdle        = "idle"
	StatusChecked     = "checked"
	StatusDownloading = "downloading"
	StatusReady       = "ready"
	StatusFailed      = "failed"
)

// UpdateStatus is the authoritative single-row update state. It is
// persisted to state.json inside the update directory and is the ONLY
// source of truth for every piece of update UI (status-bar badge, update
// modal, About panel): the frontend renders from this row — never from
// session-local event variables — so closing a modal or restarting the
// app can never "forget" a finished download.
type UpdateStatus struct {
	Status string `json:"status"`
	// Current is the version of the RUNNING build (re-filled on load so
	// the row always reflects the binary that read it).
	Current string `json:"current,omitempty"`
	Latest  string `json:"latest,omitempty"`
	// LocalPath is where the staged installer lives once status=ready.
	LocalPath string `json:"localPath,omitempty"`
	// Error is the raw download failure message for status=failed.
	Error string `json:"error,omitempty"`
	// Written/Total drive the progress bar while status=downloading.
	Written int64 `json:"written"`
	Total   int64 `json:"total"`
	// Info is the metadata of the version this row refers to. It carries
	// json tags (see updater.UpdateInfo) so persisting it inside this row
	// is safe.
	Info *updater.UpdateInfo `json:"info,omitempty"`
}

// updateManager owns the authoritative update state machine: a single
// persisted row plus the background download goroutine. All mutations go
// through its mutex, every mutation is persisted before the matching
// lifecycle event is emitted, so the frontend can rebuild its view from
// either the event or a GetUpdateStatus pull and land on the same state.
type updateManager struct {
	cfg  UpdaterConfig
	emit func(event string, payload interface{})

	mu        sync.Mutex
	st        UpdateStatus
	statePath string
	cancel    context.CancelFunc
}

// newUpdateManager builds the manager, loads the persisted row and runs
// startup recovery (re-verify a staged installer, fall back to scanning
// the cache dir, wipe stale state after an upgrade). Called once from
// InitUpdater, before the window shows.
func newUpdateManager(cfg UpdaterConfig, emit func(string, interface{})) *updateManager {
	m := &updateManager{cfg: cfg, emit: emit}
	m.st = UpdateStatus{Status: StatusIdle, Current: cfg.Version}
	dir, err := updater.UpdateDir()
	if err != nil {
		// 没有可用的数据目录时状态机退化为纯内存模式（不持久化、无恢复）。
		slog.Warn(fmt.Sprintf("update dir unavailable, state machine runs in-memory: %v", err))
		return m
	}
	m.statePath = filepath.Join(dir, "state.json")
	m.load()
	m.recover(dir)
	return m
}

// load reads state.json. A missing or corrupt file means "start fresh
// from idle" — never an error surfaced to the user.
func (m *updateManager) load() {
	if m.statePath == "" {
		return
	}
	data, err := os.ReadFile(m.statePath)
	if err != nil {
		return
	}
	var st UpdateStatus
	if err := json.Unmarshal(data, &st); err != nil {
		slog.Warn(fmt.Sprintf("ignoring corrupt update state.json: %v", err))
		return
	}
	if st.Status == "" {
		return
	}
	// 保留持久化时的 Current：recover() 靠它识别“行由旧构建写入”。
	// （读进来就覆盖成运行版本会让那次比较永远相等，变成死代码。）
	// recover() 处理完后 Current 无论如何都会归位为本次运行的版本。
	m.st = st
}

// persistLocked writes the row to state.json (write temp + rename so a
// crash mid-write cannot corrupt the previous state).
func (m *updateManager) persistLocked() {
	if m.statePath == "" {
		return
	}
	data, err := json.MarshalIndent(m.st, "", "  ")
	if err != nil {
		return
	}
	tmp := m.statePath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		slog.Warn(fmt.Sprintf("persist update state: %v", err))
		return
	}
	if err := os.Rename(tmp, m.statePath); err != nil {
		slog.Warn(fmt.Sprintf("persist update state: %v", err))
	}
}

// snapshot returns a copy of the authoritative row.
func (m *updateManager) snapshot() UpdateStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.st
}

// noteCheck feeds a successful server check into the state machine:
//   - a download in flight / a finished download is never disturbed
//     (metadata of the same version is refreshed in place — the changelog
//     may have changed on the server), except a ready row whose target
//     is no longer newer than the running build — that one is wiped;
//   - an available version moves idle/checked to "checked" and emits
//     "update:available" (the passive badge lights up);
//   - a failed state only resets when the server now offers a DIFFERENT
//     version — retrying the same failed download should stay visibly
//     failed;
//   - when the server no longer advertises an update (rollback), checked
//     goes back to idle and the badge goes dark.
func (m *updateManager) noteCheck(res *updater.CheckResult) {
	if res == nil {
		return
	}
	m.mu.Lock()
	m.st.Current = res.Current
	switch m.st.Status {
	case StatusDownloading, StatusReady:
		// 已就绪但目标已不比运行版本新（典型：目标版本被手动安装过）：
		// 服务器都答复"没有更新"了，这行 ready 是陈旧的，就地作废。
		if m.st.Status == StatusReady {
			if t := rowTargetVersion(m.st); t != "" && !updater.VersionNewer(t, m.cfg.Version) {
				m.st = UpdateStatus{Status: StatusIdle, Current: res.Current}
				if dir, err := updater.UpdateDir(); err == nil {
					m.cleanupCacheLocked(dir)
				}
				m.persistLocked()
				out := m.st
				m.mu.Unlock()
				if m.emit != nil {
					m.emit("update:cancelled", out)
				}
				return
			}
		}
		// 下载中 / 已就绪：绝不打断。同版本时仅就地刷新元数据。
		if res.Info != nil && m.st.Info != nil && res.Info.Version == m.st.Info.Version {
			m.st.Info = res.Info
			m.persistLocked()
		}
		m.mu.Unlock()
		return
	}
	if !res.HasUpdate {
		if m.st.Status == StatusChecked {
			// 服务器上没有新版本了（回滚/撤包）→ 回到 idle，角标熄灭。
			m.st.Status = StatusIdle
			m.st.Latest = res.Latest
			m.st.Info = nil
			m.st.Error = ""
			m.persistLocked()
		}
		m.mu.Unlock()
		return
	}
	versionChanged := m.st.Info == nil || res.Info == nil || res.Info.Version != m.st.Info.Version
	m.st.Status = StatusChecked
	m.st.Latest = res.Latest
	m.st.Info = res.Info
	if versionChanged {
		m.st.Error = ""
	}
	m.persistLocked()
	out := m.st
	m.mu.Unlock()
	if m.emit != nil {
		m.emit("update:available", out)
	}
}

// startDownload kicks off (or idempotently no-ops) the background
// download and returns the row as seen at call time (status=downloading).
// The download runs on a dedicated context that deliberately ignores the
// RPC request context: it must survive the calling component unmounting
// and only stop via CancelUpdateDownload or app shutdown. A target that
// is not newer than the running build is refused outright — staging the
// running/older version is exactly what produced the never-clearing
// "ready" badge.
func (m *updateManager) startDownload(info *updater.UpdateInfo) (UpdateStatus, error) {
	if info == nil {
		return UpdateStatus{}, fmt.Errorf("missing update info")
	}
	// 目标必须比运行版本新：下载“已经是的版本”不是本功能的目的，
	// 也正是“更新已就绪”角标清不掉那次事故的直接来源。
	if !updater.VersionNewer(info.Version, m.cfg.Version) {
		return UpdateStatus{}, fmt.Errorf("update target %q is not newer than running version %q", info.Version, m.cfg.Version)
	}
	dir, err := updater.UpdateDir()
	if err != nil {
		return UpdateStatus{}, err
	}
	m.mu.Lock()
	if m.st.Status == StatusDownloading {
		// 已在下载：幂等，返回当前进度快照即可。
		out := m.st
		m.mu.Unlock()
		return out, nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	m.cancel = cancel
	m.st.Status = StatusDownloading
	m.st.Info = info
	m.st.Latest = info.Version
	m.st.LocalPath = ""
	m.st.Error = ""
	m.st.Written = 0
	m.st.Total = info.Size
	m.persistLocked()
	out := m.st
	m.mu.Unlock()

	go m.runDownload(ctx, dir, info)
	return out, nil
}

// runDownload performs the actual download off the caller's goroutine and
// drives the terminal transitions (ready / cancelled / failed). Success
// and cancellation are decided AFTER the download returns, guarded by the
// transition helper: a cancel that lands while the goroutine is still
// between return and transition simply wins, and the goroutine's result
// is dropped.
func (m *updateManager) runDownload(ctx context.Context, dir string, info *updater.UpdateInfo) {
	var lastEmit time.Time
	path, err := updater.DownloadInfo(ctx, m.cfg.BaseURL, info, dir, func(written, total int64) {
		// 进度节流：64KB 一块太碎，150ms 合并一次足够丝滑。
		m.mu.Lock()
		m.st.Written = written
		m.st.Total = total
		send := time.Since(lastEmit) >= 150*time.Millisecond
		if send {
			lastEmit = time.Now()
		}
		m.mu.Unlock()
		if send && m.emit != nil {
			m.emit("update:progress", UpdateProgress{Written: written, Total: total})
		}
	})

	switch {
	case err == nil:
		m.transition(func(st *UpdateStatus) {
			st.Status = StatusReady
			st.LocalPath = path
			st.Error = ""
			st.Written = st.Total
		}, "update:ready")
	case ctx.Err() != nil:
		// 取消不是失败：静默回到 checked，不发 failed、不发错误。
		m.transition(func(st *UpdateStatus) {
			st.Status = StatusChecked
			st.Error = ""
			st.Written = 0
		}, "update:cancelled")
	default:
		// 下载失败是硬失败：记录原始错误，红色角标 + 重试按钮。
		m.transition(func(st *UpdateStatus) {
			st.Status = StatusFailed
			st.Error = err.Error()
		}, "update:failed")
	}
}

// cancelDownload aborts an in-flight download. Cancellation is NOT a
// failure: the row goes back to "checked" (blue badge, retry available),
// no "update:failed" event is emitted and no error is returned. When no
// download is running it is a harmless no-op returning the live row.
func (m *updateManager) cancelDownload() UpdateStatus {
	m.mu.Lock()
	if m.st.Status != StatusDownloading {
		out := m.st
		m.mu.Unlock()
		return out
	}
	if m.cancel != nil {
		m.cancel()
		m.cancel = nil
	}
	// 立即转移状态，UI 不必等 goroutine 从 read 循环里醒来；
	// runDownload 的 transition 会发现状态已变而丢弃自己的结果。
	m.st.Status = StatusChecked
	m.st.Error = ""
	m.st.Written = 0
	m.persistLocked()
	out := m.st
	m.mu.Unlock()
	if m.emit != nil {
		m.emit("update:cancelled", out)
	}
	return out
}

// transition applies a mutation to the authoritative row, persists it and
// emits the matching lifecycle event with the post-transition snapshot.
// The mutation only lands while the row is still "downloading": anything
// else means a cancel already moved the state on and this result is
// obsolete.
func (m *updateManager) transition(mutate func(*UpdateStatus), event string) {
	m.mu.Lock()
	if m.st.Status != StatusDownloading {
		m.mu.Unlock()
		return
	}
	mutate(&m.st)
	m.persistLocked()
	out := m.st
	m.mu.Unlock()
	if m.emit != nil {
		m.emit(event, out)
	}
}

// recover normalises the persisted row after a fresh process start:
//   - an upgrade was installed since the row was written (Current changed)
//     → the staged installer is obsolete → wipe to idle and clean the cache;
//   - the row's target version is no longer newer than the running build
//     (the target was installed manually / the same version was
//     reinstalled) → the row is meaningless → wipe to idle and clean the
//     cache;
//   - "ready" → re-verify the staged installer (sha256 + signature); if it
//     no longer matches, fall back to scanning the cache dir for the newest
//     complete package of the same version — this covers "下载完没装就重启了应用";
//   - "downloading" → the process died mid-download: same scan, otherwise
//     drop the partial file and go back to "checked";
//   - checked / failed / idle are kept as-is so the badge still reflects
//     the state the user left behind.
func (m *updateManager) recover(dir string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	// 整包升级后（运行版本变了）：旧状态与缓存一律作废。
	if m.st.Current != "" && m.cfg.Version != "" && m.st.Current != m.cfg.Version {
		m.st = UpdateStatus{Status: StatusIdle, Current: m.cfg.Version}
		m.cleanupCacheLocked(dir)
		m.persistLocked()
		return
	}

	// 目标版本已不比运行版本新（手动装过目标版本/重装同版本/服务器
	// 回滚）：这行状态失去了全部意义，同样作废。否则一次陈旧的 ready
	// 会在每次启动时被重新确认，"更新已就绪"角标永远清不掉。
	if t := rowTargetVersion(m.st); t != "" && !updater.VersionNewer(t, m.cfg.Version) {
		m.st = UpdateStatus{Status: StatusIdle, Current: m.cfg.Version}
		m.cleanupCacheLocked(dir)
		m.persistLocked()
		return
	}

	if m.st.Status != StatusReady && m.st.Status != StatusDownloading {
		return
	}

	// 状态行损坏（无元数据）→ 一切重来。
	if m.st.Info == nil {
		m.st = UpdateStatus{Status: StatusIdle, Current: m.cfg.Version}
		m.persistLocked()
		return
	}

	// 主路径：就地重校验上次记录的文件。
	if m.st.LocalPath != "" && updater.VerifyStaged(m.st.LocalPath, m.st.Info) == nil {
		m.st.Status = StatusReady
		m.persistLocked()
		return
	}

	// 兜底：扫描缓存目录里同版本的完整包（按修改时间取最新）。
	if path := scanStaged(dir, m.st.Info); path != "" {
		m.st.LocalPath = path
		m.st.Status = StatusReady
		m.persistLocked()
		return
	}

	// 彻底没戏：清掉残留半包，回到 checked（蓝色角标，可重新下载）。
	if m.st.LocalPath != "" {
		_ = os.Remove(m.st.LocalPath)
	}
	m.st.LocalPath = ""
	m.st.Error = ""
	m.st.Status = StatusChecked
	m.persistLocked()
}

// rowTargetVersion returns the version a row is working towards: the
// staged Info's version, falling back to Latest.
func rowTargetVersion(st UpdateStatus) string {
	if st.Info != nil && st.Info.Version != "" {
		return st.Info.Version
	}
	return st.Latest
}

// scanStaged looks for the newest KuGit-setup-*.exe in dir whose bytes
// still verify against info (sha256 + signature). Returns "" when nothing
// usable is found — a partial/corrupt leftover never passes verification.
func scanStaged(dir string, info *updater.UpdateInfo) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	var best string
	var bestTime time.Time
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), "KuGit-setup-") || !strings.HasSuffix(e.Name(), ".exe") {
			continue
		}
		p := filepath.Join(dir, e.Name())
		if updater.VerifyStaged(p, info) != nil {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		if best == "" || fi.ModTime().After(bestTime) {
			best, bestTime = p, fi.ModTime()
		}
	}
	return best
}

// cleanupCacheLocked removes staged installers left behind by an older
// build (called right after the state row was wiped post-upgrade).
func (m *updateManager) cleanupCacheLocked(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if strings.HasPrefix(e.Name(), "KuGit-setup-") {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}
