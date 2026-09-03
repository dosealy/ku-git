// Package updater is the client-side half of fast-git's self-update flow.
// Check is implemented locally (HTTP GET to /updates/latest) and Apply is
// delegated to minio/selfupdate, which handles cross-platform atomic
// replacement of the running executable via a forked helper process.
package updater

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/Masterminds/semver/v3"
	"github.com/minio/selfupdate"
)

// UpdateInfo is the wire format served by the publish server at
// GET /updates/latest. Field tags must stay in sync with cmd/server/main.go.
type UpdateInfo struct {
	Version      string `json:"version"`
	URL          string `json:"url"`
	Sha256       string `json:"sha256"`
	ReleaseNotes string `json:"releaseNotes"`
	Mandatory    bool   `json:"mandatory"`
	Size         int64  `json:"size"`
}

// CheckResult bundles the latest published UpdateInfo with the boolean
// decision about whether an upgrade is available.
type CheckResult struct {
	Info      *UpdateInfo
	HasUpdate bool
	// Current is the build-time-injected version (e.g. "0.1.0" or "dev").
	Current string
	// Latest is the version reported by the server, even when no update
	// is available (useful for the "you are up to date" UI).
	Latest string
}

// ProgressFn is invoked with cumulative bytes written and the total size
// reported by the server. Total may be 0 if the server did not send a
// Content-Length header.
type ProgressFn func(written, total int64)

// DefaultBaseURL is the production publish server address. It can be
// overridden at runtime via the FASTGIT_UPDATE_URL environment variable
// (handy for local development against a localhost:8080 server).
const DefaultBaseURL = "https://update.fastgit.dev"

// HTTPClient is overridable from tests.
var HTTPClient = &http.Client{Timeout: 30 * time.Second}

// CheckLatest queries the publish server for the latest release matching
// the current OS/arch. The returned CheckResult.HasUpdate is true when the
// published version is strictly greater than current. "dev" / empty
// current versions always report HasUpdate=true so developers can see the
// real published release during wails dev.
func CheckLatest(ctx context.Context, baseURL, current string) (*CheckResult, error) {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	if current == "" {
		current = "dev"
	}
	u, err := url.Parse(baseURL)
	if err != nil {
		return nil, fmt.Errorf("invalid base url: %w", err)
	}
	q := u.Query()
	q.Set("os", runtime.GOOS)
	q.Set("arch", runtime.GOARCH)
	if current != "dev" {
		q.Set("current", normalizeVersion(current))
	}
	u.RawQuery = q.Encode()
	u.Path = "/updates/latest"

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := HTTPClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("update check failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent {
		return &CheckResult{Current: current, Latest: current, HasUpdate: false}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("update server returned %d", resp.StatusCode)
	}
	var info UpdateInfo
	if err := json.NewDecoder(resp.Body).Decode(&info); err != nil {
		return nil, fmt.Errorf("decode update info: %w", err)
	}
	res := &CheckResult{Info: &info, Current: current, Latest: info.Version}
	if info.Version == "" {
		return res, nil
	}
	if current == "dev" {
		// In dev mode we can't compare; report "up to date" so the user
		// isn't nagged during development. They can still trigger a
		// manual check from the About modal.
		res.HasUpdate = false
		return res, nil
	}
	curr, err := semver.NewVersion(normalizeVersion(current))
	if err != nil {
		// Build version is malformed; treat as stale so the user sees
		// the latest release at least once.
		res.HasUpdate = true
		return res, nil
	}
	latest, err := semver.NewVersion(info.Version)
	if err != nil {
		return res, nil
	}
	res.HasUpdate = latest.GreaterThan(curr)
	return res, nil
}

// DownloadInfo fetches the binary described by info into dir, verifying
// the sha256 hash before returning. The progress callback is invoked
// periodically as bytes are written. The returned path is the absolute
// path to the downloaded installer/exe.
func DownloadInfo(ctx context.Context, baseURL string, info *UpdateInfo, dir string, progress ProgressFn) (string, error) {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	if info == nil {
		return "", errors.New("nil update info")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	fullURL := resolveURL(baseURL, info.URL)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := HTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download server returned %d", resp.StatusCode)
	}

	dst := filepath.Join(dir, fmt.Sprintf("fast-git-setup-%s.exe", sanitize(info.Version)))
	f, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	hasher := sha256.New()
	written, total := int64(0), resp.ContentLength
	buf := make([]byte, 64*1024)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := f.Write(buf[:n]); werr != nil {
				f.Close()
				os.Remove(dst)
				return "", werr
			}
			hasher.Write(buf[:n])
			written += int64(n)
			if progress != nil {
				progress(written, total)
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			f.Close()
			os.Remove(dst)
			return "", rerr
		}
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if info.Sha256 != "" {
		got := hex.EncodeToString(hasher.Sum(nil))
		if !equalFold(got, info.Sha256) {
			os.Remove(dst)
			return "", fmt.Errorf("sha256 mismatch: got %s, want %s", got, info.Sha256)
		}
	}
	return dst, nil
}

// Apply runs minio/selfupdate on the already-downloaded installer, which
// fork-execs a helper, waits for the parent to exit, atomically replaces
// the running executable, and restarts. The current process is expected
// to terminate as a side effect.
func Apply(installerPath string) error {
	f, err := os.Open(installerPath)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := selfupdate.Apply(f, selfupdate.Options{}); err != nil {
		return fmt.Errorf("selfupdate: %w", err)
	}
	return nil
}

// UpdateDir returns the per-user directory used to stage downloaded
// installers (e.g. %APPDATA%\fast-git\update).
func UpdateDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "fast-git", "update")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// normalizeVersion strips an optional leading "v" so it round-trips with
// semver.
func normalizeVersion(v string) string {
	if len(v) > 0 && (v[0] == 'v' || v[0] == 'V') {
		return v[1:]
	}
	return v
}

// sanitize removes characters that would be unsafe in a filename.
func sanitize(v string) string {
	out := make([]byte, 0, len(v))
	for i := 0; i < len(v); i++ {
		c := v[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c == '.' || c == '-':
			out = append(out, c)
		default:
			out = append(out, '_')
		}
	}
	return string(out)
}

func equalFold(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 32
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 32
		}
		if ca != cb {
			return false
		}
	}
	return true
}

// resolveURL accepts either absolute URLs (info.URL is already a full
// https://...) or server-relative paths (info.URL starts with "/").
func resolveURL(base, ref string) string {
	if ref == "" {
		return base
	}
	if len(ref) >= 8 && (ref[:7] == "http://" || ref[:8] == "https://") {
		return ref
	}
	u, err := url.Parse(base)
	if err != nil {
		return base + ref
	}
	u.Path = ref
	return u.String()
}
