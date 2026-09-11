// Package updater is the client-side half of KuGit's self-update flow.
// Check is implemented locally (HTTP GET to /updates/latest) and Apply
// re-verifies the staged installer and schedules its silent installation:
// a detached helper polls until this process exits, runs the NSIS
// installer with /S, verifies the binary was actually replaced and
// relaunches the app — surfacing a dialog + install.log on failure.
//
// Trust model: the downloaded installer is only applied after BOTH
//   - its SHA-256 matches the value from /updates/latest, AND
//   - its Ed25519 signature verifies against the public key embedded in
//     this binary (ReleasePublicKeyB64 / the KUGIT_UPDATE_PUBKEY override).
//
// The signature is the real integrity anchor: the SHA-256 comes from the
// same server as the binary, so on its own it protects against nothing
// more than corruption. build/publish.ps1 produces the signature with the
// release private key (never in the repo). When no public key is
// configured the updater refuses to apply anything — fail closed.
package updater

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"

	"github.com/Masterminds/semver/v3"
)

// ReleasePublicKeyB64 is the base64 (std) Ed25519 public key that release
// installers are signed with. It is compiled into every build; the
// matching private key lives only in the release pipeline
// (build/.release-signing-key, gitignored). Override at runtime with
// KUGIT_UPDATE_PUBKEY for staging against a different signer.
const ReleasePublicKeyB64 = "qB7U80DGfZFbgFFG55wvEF1Qe9vBmoDuVVFELAxWNXQ="

// releasePublicKey returns the configured Ed25519 verification key, or an
// error when none is set / it is malformed. A missing key is fatal for
// Apply: we never install an unverifiable binary.
func releasePublicKey() (ed25519.PublicKey, error) {
	b64 := os.Getenv("KUGIT_UPDATE_PUBKEY")
	if b64 == "" {
		b64 = ReleasePublicKeyB64
	}
	if strings.TrimSpace(b64) == "" {
		return nil, errors.New("no release signing public key configured")
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil {
		return nil, fmt.Errorf("bad release public key: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("release public key must be %d bytes, got %d", ed25519.PublicKeySize, len(raw))
	}
	return ed25519.PublicKey(raw), nil
}

// UpdateInfo is the wire format served by the publish server at
// GET /updates/latest. Field tags must stay in sync with cmd/server/main.go.
type UpdateInfo struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	Sha256  string `json:"sha256"`
	// Sig is a base64 (std) Ed25519 signature over the raw installer bytes.
	Sig          string `json:"sig"`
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
// overridden at runtime via the KUGIT_UPDATE_URL environment variable
// (handy for local development against a localhost:8080 server).
const DefaultBaseURL = "https://kugit.sealy.club"

// maxInstallerBytes caps how large a downloaded installer we will buffer
// and verify. A signed release is a few tens of MB; anything an order of
// magnitude past that is a server bug or an attack, not a real build.
const maxInstallerBytes = 512 << 20 // 512 MiB

// HTTPClient serves the lightweight metadata check (small JSON bodies)
// where a short whole-client timeout is fine. Overridable from tests.
var HTTPClient = &http.Client{Timeout: 30 * time.Second}

// downloadHTTPClient deliberately has no Client.Timeout: a whole-client
// timeout cuts the response body off mid-stream once the deadline passes,
// which reliably kills large installer downloads (30s is nothing on a
// slow link). Downloads are cancelled per-request via their context
// instead of a client-wide deadline.
var downloadHTTPClient = &http.Client{}

// CheckLatest queries the publish server for the latest release matching
// the current OS/arch. The returned CheckResult.HasUpdate is true when the
// published version is strictly greater than current. "dev" builds (run
// without an injected version) short-circuit to HasUpdate=false so
// developers aren't nagged during development; they can still trigger a
// manual check from the About modal.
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
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&info); err != nil {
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
// the sha256 hash AND the Ed25519 signature before returning. The progress
// callback is invoked periodically as bytes are written. The returned path
// is the absolute path to the downloaded installer/exe.
func DownloadInfo(ctx context.Context, baseURL string, info *UpdateInfo, dir string, progress ProgressFn) (string, error) {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	if info == nil {
		return "", errors.New("nil update info")
	}
	if strings.TrimSpace(info.Sha256) == "" {
		return "", errors.New("refusing to download: update metadata has no sha256")
	}
	pubKey, err := releasePublicKey()
	if err != nil {
		return "", fmt.Errorf("refusing to download: %w", err)
	}
	if strings.TrimSpace(info.Sig) == "" {
		return "", errors.New("refusing to download: update metadata has no signature")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	fullURL, err := resolveURL(baseURL, info.URL)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, nil)
	if err != nil {
		return "", err
	}
	// 用无超时客户端：大文件下载不能被 Client.Timeout 掐断响应体，
	// 取消/退出由 ctx 负责安全中止。
	resp, err := downloadHTTPClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("download failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download server returned %d", resp.StatusCode)
	}

	dst := filepath.Join(dir, fmt.Sprintf("KuGit-setup-%s.exe", sanitize(info.Version)))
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
			if written+int64(n) > maxInstallerBytes {
				f.Close()
				os.Remove(dst)
				return "", fmt.Errorf("installer exceeds %d bytes; aborting", maxInstallerBytes)
			}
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
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(dst)
		return "", err
	}
	if err := f.Close(); err != nil {
		os.Remove(dst)
		return "", err
	}

	got := hex.EncodeToString(hasher.Sum(nil))
	if err := checkHexEqual(got, info.Sha256); err != nil {
		os.Remove(dst)
		return "", fmt.Errorf("sha256 mismatch: %w", err)
	}
	// Re-read from disk (not the in-memory hash input) so the signature
	// covers exactly the bytes that will be applied.
	if err := verifyFileSignature(dst, pubKey, info.Sig); err != nil {
		os.Remove(dst)
		return "", err
	}
	return dst, nil
}

// VerifyStaged re-checks a previously downloaded installer against the
// metadata it was downloaded with: size cap, sha256 and Ed25519
// signature, straight off disk. Used by the service-layer update state
// machine during startup recovery and the cache-dir scan fallback, and
// by Apply as the final gate before scheduling the silent install.
func VerifyStaged(path string, info *UpdateInfo) error {
	if info == nil {
		return errors.New("nil update info")
	}
	if fi, err := os.Stat(path); err != nil {
		return err
	} else if fi.Size() > maxInstallerBytes {
		return fmt.Errorf("installer exceeds %d bytes; aborting", maxInstallerBytes)
	}
	pubKey, err := releasePublicKey()
	if err != nil {
		return fmt.Errorf("refusing to verify staged installer: %w", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	got := hex.EncodeToString(sha256Sum(data))
	if err := checkHexEqual(got, info.Sha256); err != nil {
		return fmt.Errorf("sha256 mismatch: %w", err)
	}
	return verifySignature(data, pubKey, info.Sig)
}

// Apply verifies installerPath one more time (sha256 + Ed25519 signature,
// straight off disk — guards against a swap between download and apply)
// and then schedules the silent install: a detached, hidden helper waits
// for this process to exit, runs the NSIS installer with /S and relaunches
// freshly installed binary. The caller is expected to quit the
// application right after Apply returns (see RepoService.ApplyUpdate) —
// the helper polls our PID for up to 30s, so the installer never sees a
// running KuGit.exe holding file locks however long shutdown takes.
func Apply(installerPath string, info *UpdateInfo) error {
	if err := VerifyStaged(installerPath, info); err != nil {
		return err
	}
	return scheduleSilentInstall(installerPath)
}

// createNoWindow is the Windows CREATE_NO_WINDOW process creation flag
// (0x08000000); the stdlib syscall package doesn't export it.
const createNoWindow = 0x08000000

// scheduleSilentInstall spawns a detached, hidden PowerShell that outlives
// this process: it polls our PID until the app has fully exited (WebView2
// shutdown can take seconds — a fixed delay here is what let the 1.1.2
// helper install into a still-locked KuGit.exe, which NSIS silently
// skips), runs the NSIS installer with /S pinned to the current install
// directory, compares the exe's mtime before/after to detect that silent
// skip (NSIS exits 0 either way), relaunches the app, and on failure
// writes install.log next to the installer and pops up a dialog. The
// script travels as a base64 UTF-16LE -EncodedCommand, so no argv quoting
// or codepage can mangle it (including the Chinese dialog text); the
// installer arguments are passed as a raw ProcessStartInfo.Arguments
// string to preserve NSIS's "/D= last argument, never quoted" rule.
func scheduleSilentInstall(installerPath string) error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("locate running executable: %w", err)
	}
	script := buildInstallHelperScript(installerPath, exe, os.Getpid(),
		filepath.Join(filepath.Dir(installerPath), "install.log"))
	return launchInstallHelper(script)
}

// launchInstallHelper runs the helper script via `powershell
// -EncodedCommand` exactly the way production does; it is split out so the
// end-to-end test exercises the real launch path (detached, hidden, no
// console window) rather than a re-implementation.
func launchInstallHelper(script string) error {
	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
		"-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShell(script))
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("launch installer helper: %w", err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// buildInstallHelperScript renders the PowerShell payload described on
// scheduleSilentInstall. Variable names deliberately avoid PowerShell
// automatic variables ($PID, $args, ...): the app's pid arrives as $appId,
// the installer command line as $instArgs.
func buildInstallHelperScript(installerPath, exe string, pid int, logPath string) string {
	return fmt.Sprintf(`$appId = %[1]d
$installer = %[2]s
$exePath = %[3]s
$instArgs = %[4]s
$logPath = %[5]s
function Log([string]$m) {
    try { Add-Content -LiteralPath $logPath -Value ("[{0}] {1}" -f (Get-Date -Format s), $m) } catch {}
}
$i = 0
while ($i -lt 60 -and (Get-Process -Id $appId -ErrorAction SilentlyContinue)) {
    Start-Sleep -Milliseconds 500
    $i++
}
Start-Sleep -Milliseconds 500
Log ("app process gone after ~{0}s; running installer" -f (($i + 1) / 2))
$before = [datetime]::MinValue
try { $before = (Get-Item -LiteralPath $exePath).LastWriteTimeUtc } catch {}
$code = 0
try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $installer
    $psi.Arguments = $instArgs
    $psi.UseShellExecute = $false
    $p = [System.Diagnostics.Process]::Start($psi)
    if (-not $p.WaitForExit(300000)) {
        try { $p.Kill() } catch {}
        $code = -2
        Log "installer timed out after 5 minutes and was killed"
    } else {
        $code = $p.ExitCode
        Log ("installer exit code: {0}" -f $code)
    }
} catch {
    $code = -1
    Log ("installer failed to start: {0}" -f $_.Exception.Message)
}
$after = [datetime]::MinValue
try { $after = (Get-Item -LiteralPath $exePath).LastWriteTimeUtc } catch {}
try { Start-Process -FilePath $exePath } catch { Log ("relaunch failed: {0}" -f $_.Exception.Message) }
if ($code -ne 0 -or $after -le $before) {
    Log ("update failed: exitCode={0} exeReplaced={1}" -f $code, ($after -gt $before))
    try {
        $ws = New-Object -ComObject WScript.Shell
        [void]$ws.Popup(("KuGit 更新安装失败，已恢复启动原版本。详情见 {0}" -f $logPath), 0, 'KuGit 更新', 16)
    } catch {}
}
Log "helper done"
`, pid, psQuote(installerPath), psQuote(exe), psQuote("/S"+installDirSwitch(exe)), psQuote(logPath))
}

// encodePowerShell converts script to the UTF-16LE base64 form that
// powershell -EncodedCommand expects.
func encodePowerShell(script string) string {
	units := utf16.Encode([]rune(script))
	b := make([]byte, 2*len(units))
	for i, u := range units {
		binary.LittleEndian.PutUint16(b[2*i:], u)
	}
	return base64.StdEncoding.EncodeToString(b)
}

// psQuote wraps s in PowerShell single quotes, the only escaping they
// ever need being a doubled single quote.
func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// installDirSwitch renders the NSIS "/D=<dir>" override that pins a silent
// upgrade to the directory the app currently runs from, so custom install
// locations survive in-app updates. NSIS requires /D= as the last argument
// without quotes (spaces are fine); the raw process command line cannot
// safely carry an embedded quote, so such exotic paths skip the override
// and fall back to the installer's InstallDirRegKey memory (or its
// default).
func installDirSwitch(exe string) string {
	dir := filepath.Dir(exe)
	if strings.ContainsAny(dir, `%"^&<>|`) {
		return ""
	}
	return " /D=" + dir
}

func sha256Sum(b []byte) []byte {
	h := sha256.Sum256(b)
	return h[:]
}

// verifyFileSignature reads path and checks its Ed25519 signature.
func verifyFileSignature(path string, pub ed25519.PublicKey, sigB64 string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return verifySignature(data, pub, sigB64)
}

// verifySignature checks a base64 (std) Ed25519 signature over data.
func verifySignature(data []byte, pub ed25519.PublicKey, sigB64 string) error {
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(sigB64))
	if err != nil {
		return fmt.Errorf("bad signature encoding: %w", err)
	}
	if len(sig) != ed25519.SignatureSize {
		return fmt.Errorf("signature must be %d bytes, got %d", ed25519.SignatureSize, len(sig))
	}
	if !ed25519.Verify(pub, data, sig) {
		return errors.New("installer signature verification failed")
	}
	return nil
}

// checkHexEqual compares two hex strings case-insensitively in constant
// time (decoded to bytes first, so length/charset issues surface as
// explicit errors rather than a silent mismatch).
func checkHexEqual(got, want string) error {
	gb, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(got)))
	if err != nil {
		return fmt.Errorf("computed hash not hex: %w", err)
	}
	wb, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(want)))
	if err != nil {
		return fmt.Errorf("expected hash not hex: %w", err)
	}
	if subtle.ConstantTimeCompare(gb, wb) != 1 {
		return fmt.Errorf("got %s, want %s", got, want)
	}
	return nil
}

// UpdateDir returns the per-user directory used to stage downloaded
// installers (e.g. %APPDATA%\kugit\update).
func UpdateDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "kugit", "update")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

// normalizeVersion strips an optional leading "v" so it round-trips with
// semver.
// VersionNewer reports whether target is strictly newer than current,
// using the same parsing rules as CheckLatest. A target that cannot be
// parsed is never "newer" (a row pointing at a garbage version is
// obsolete); a current that cannot be parsed (e.g. "dev") keeps the row
// — we cannot judge it locally.
func VersionNewer(target, current string) bool {
	t, err := semver.NewVersion(normalizeVersion(target))
	if err != nil {
		return false
	}
	c, err := semver.NewVersion(normalizeVersion(current))
	if err != nil {
		return true
	}
	return t.GreaterThan(c)
}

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

// resolveURL turns info.URL into an absolute download URL, enforcing that
// the download stays on the same host as the update channel and never
// downgrades to plaintext HTTP.
//
//   - "" / "/path"      -> joined onto base (base's scheme + host)
//   - "https://<base-host>/path" -> allowed as-is
//   - anything else (other host, http://, ftp://, ...) -> rejected
func resolveURL(base, ref string) (string, error) {
	bu, err := url.Parse(base)
	if err != nil {
		return "", fmt.Errorf("invalid base url: %w", err)
	}
	ref = strings.TrimSpace(ref)
	if ref == "" {
		return bu.String(), nil
	}
	if strings.Contains(ref, "://") {
		ru, err := url.Parse(ref)
		if err != nil {
			return "", fmt.Errorf("invalid download url: %w", err)
		}
		// Allow plain http only when the update channel itself is http
		// (local dev against http://localhost:8080).
		if ru.Scheme != bu.Scheme {
			return "", fmt.Errorf("download url scheme %q does not match update channel %q", ru.Scheme, bu.Scheme)
		}
		if !strings.EqualFold(ru.Host, bu.Host) {
			return "", fmt.Errorf("download url host %q is not the update channel host %q", ru.Host, bu.Host)
		}
		return ru.String(), nil
	}
	// Relative path: pin scheme+host from base, take path/query from ref.
	rel, err := url.Parse(ref)
	if err != nil {
		return "", fmt.Errorf("invalid download path: %w", err)
	}
	out := *bu
	out.Path = rel.Path
	out.RawQuery = rel.RawQuery
	return out.String(), nil
}
