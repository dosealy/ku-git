// Package updater is the client-side half of KuGit's self-update flow.
// Check is implemented locally (HTTP GET to /updates/latest) and Apply is
// delegated to minio/selfupdate, which handles cross-platform atomic
// replacement of the running executable via a forked helper process.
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
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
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
	"strings"
	"time"

	"github.com/Masterminds/semver/v3"
	"github.com/minio/selfupdate"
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
const DefaultBaseURL = "https://update.kugit.dev"

// maxInstallerBytes caps how large a downloaded installer we will buffer
// and verify. A signed release is a few tens of MB; anything an order of
// magnitude past that is a server bug or an attack, not a real build.
const maxInstallerBytes = 512 << 20 // 512 MiB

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
	resp, err := HTTPClient.Do(req)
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

// Apply verifies installerPath one more time (sha256 + Ed25519 signature,
// straight off disk — guards against a swap between download and apply)
// and then runs minio/selfupdate, which fork-execs a helper, waits for the
// parent to exit, atomically replaces the running executable, and
// restarts. The current process is expected to terminate as a side effect.
func Apply(installerPath string, info *UpdateInfo) error {
	if info == nil {
		return errors.New("nil update info")
	}
	pubKey, err := releasePublicKey()
	if err != nil {
		return fmt.Errorf("refusing to apply update: %w", err)
	}
	data, err := os.ReadFile(installerPath)
	if err != nil {
		return err
	}
	if int64(len(data)) > maxInstallerBytes {
		return fmt.Errorf("installer exceeds %d bytes; aborting", maxInstallerBytes)
	}
	got := hex.EncodeToString(sha256Sum(data))
	if err := checkHexEqual(got, info.Sha256); err != nil {
		return fmt.Errorf("sha256 mismatch before apply: %w", err)
	}
	if err := verifySignature(data, pubKey, info.Sig); err != nil {
		return err
	}
	if err := selfupdate.Apply(bytes.NewReader(data), selfupdate.Options{}); err != nil {
		return fmt.Errorf("selfupdate: %w", err)
	}
	return nil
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
