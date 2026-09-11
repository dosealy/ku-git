package updater

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestResolveURL(t *testing.T) {
	cases := []struct {
		base, ref string
		want      string
		wantErr   bool
	}{
		{"https://update.kugit.dev", "/updates/download/1.0?os=windows", "https://update.kugit.dev/updates/download/1.0?os=windows", false},
		{"https://update.kugit.dev", "", "https://update.kugit.dev", false},
		{"https://update.kugit.dev", "https://update.kugit.dev/x", "https://update.kugit.dev/x", false},
		{"http://localhost:8080", "/x", "http://localhost:8080/x", false},
		// downgrade / off-host / exotic scheme must all be rejected
		{"https://update.kugit.dev", "http://update.kugit.dev/x", "", true},
		{"https://update.kugit.dev", "https://evil.example/x", "", true},
		{"https://update.kugit.dev", "ftp://update.kugit.dev/x", "", true},
	}
	for _, c := range cases {
		got, err := resolveURL(c.base, c.ref)
		if c.wantErr {
			if err == nil {
				t.Errorf("resolveURL(%q,%q) = %q, want error", c.base, c.ref, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("resolveURL(%q,%q) unexpected error: %v", c.base, c.ref, err)
			continue
		}
		if got != c.want {
			t.Errorf("resolveURL(%q,%q) = %q, want %q", c.base, c.ref, got, c.want)
		}
	}
}

func TestCheckHexEqual(t *testing.T) {
	if err := checkHexEqual("ABCD", "abcd"); err != nil {
		t.Errorf("case-insensitive hex should match: %v", err)
	}
	if err := checkHexEqual("abcd", "abce"); err == nil {
		t.Error("different hashes must not match")
	}
	if err := checkHexEqual("nothex", "abcd"); err == nil {
		t.Error("non-hex input must error")
	}
}

func TestDownloadInfoRequiresSignature(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(nil)
	t.Setenv("KUGIT_UPDATE_PUBKEY", base64.StdEncoding.EncodeToString(pub))

	payload := []byte("pretend installer")
	sum := sha256.Sum256(payload)
	hexSum := hex.EncodeToString(sum[:])
	sig := base64.StdEncoding.EncodeToString(ed25519.Sign(priv, payload))

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(payload)
	}))
	defer srv.Close()

	dir := t.TempDir()

	// No signature -> refused.
	if _, err := DownloadInfo(context.Background(), srv.URL, &UpdateInfo{
		Version: "1.0", URL: "/d", Sha256: hexSum,
	}, dir, nil); err == nil || !strings.Contains(err.Error(), "signature") {
		t.Fatalf("expected refusal without signature, got %v", err)
	}

	// Wrong signature -> refused.
	if _, err := DownloadInfo(context.Background(), srv.URL, &UpdateInfo{
		Version: "1.0", URL: "/d", Sha256: hexSum, Sig: base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)),
	}, dir, nil); err == nil {
		t.Fatal("expected refusal with bad signature")
	}

	// Correct sha + sig -> accepted.
	got, err := DownloadInfo(context.Background(), srv.URL, &UpdateInfo{
		Version: "1.0", URL: "/d", Sha256: hexSum, Sig: sig,
	}, dir, nil)
	if err != nil {
		t.Fatalf("valid download rejected: %v", err)
	}
	if b, _ := os.ReadFile(got); string(b) != string(payload) {
		t.Fatalf("downloaded content mismatch")
	}
	if filepath.Dir(got) != dir {
		t.Fatalf("unexpected download dir: %s", got)
	}
}

func TestDownloadInfoRejectsBadSha(t *testing.T) {
	pub, _, _ := ed25519.GenerateKey(nil)
	t.Setenv("KUGIT_UPDATE_PUBKEY", base64.StdEncoding.EncodeToString(pub))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("data"))
	}))
	defer srv.Close()
	if _, err := DownloadInfo(context.Background(), srv.URL, &UpdateInfo{
		Version: "1.0", URL: "/d",
		Sha256: strings.Repeat("0", 64),
		Sig:    base64.StdEncoding.EncodeToString(make([]byte, ed25519.SignatureSize)),
	}, t.TempDir(), nil); err == nil {
		t.Fatal("expected sha256 mismatch error")
	}
}

func TestVersionNewer(t *testing.T) {
	cases := []struct {
		target, current string
		want            bool
	}{
		{"1.1.3", "1.1.2", true},
		{"1.2.0", "1.1.9", true},
		{"2.0.0", "1.9.9", true},
		{"v1.1.3", "1.1.2", true},
		{"1.1.2", "1.1.2", false},
		{"1.1.1", "1.1.2", false},
		{"1.1.2", "1.1.3", false},
		{"garbage", "1.1.2", false},
		{"", "1.1.2", false},
		{"1.1.3", "dev", true},
		{"1.1.3", "", true},
	}
	for _, c := range cases {
		if got := VersionNewer(c.target, c.current); got != c.want {
			t.Errorf("VersionNewer(%q, %q) = %v, want %v", c.target, c.current, got, c.want)
		}
	}
}

func TestEncodePowerShellRoundTrip(t *testing.T) {
	samples := []string{
		"",
		"Write-Host hello",
		"KuGit 更新安装失败，已恢复启动原版本。",
		"quote \" ' tick ` amp & pipe | crlf \r\n tab \t",
	}
	for _, s := range samples {
		raw, err := base64.StdEncoding.DecodeString(encodePowerShell(s))
		if err != nil {
			t.Fatalf("bad base64 for %q: %v", s, err)
		}
		if len(raw)%2 != 0 {
			t.Fatalf("encoded bytes not UTF-16LE aligned for %q", s)
		}
		units := make([]uint16, len(raw)/2)
		for i := range units {
			units[i] = binary.LittleEndian.Uint16(raw[2*i:])
		}
		if got := string(utf16.Decode(units)); got != s {
			t.Errorf("round-trip mismatch: got %q want %q", got, s)
		}
	}
}

func TestPsQuote(t *testing.T) {
	cases := []struct{ in, want string }{
		{`C:\Program Files\KuGit`, `'C:\Program Files\KuGit'`},
		{`it's`, `'it''s'`},
	}
	for _, c := range cases {
		if got := psQuote(c.in); got != c.want {
			t.Errorf("psQuote(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestBuildInstallHelperScript(t *testing.T) {
	installer := `C:\Users\do\AppData\kugit\update\KuGit-setup.exe`
	exe := `C:\Program Files\KuGit\KuGit.exe`
	logPath := `C:\Users\do\AppData\kugit\update\install.log`
	script := buildInstallHelperScript(installer, exe, 4242, logPath)

	for _, want := range []string{
		"$appId = 4242",
		psQuote(installer),
		psQuote(exe),
		psQuote(logPath),
		// clean dir -> silent switch pinned to the running install dir
		"'/S /D=" + filepath.Dir(exe) + "'",
		// PID poll instead of a fixed sleep, and the mtime-based
		// locked-file (NSIS silent skip) detection
		"Get-Process -Id $appId",
		"LastWriteTimeUtc",
		"KuGit 更新安装失败",
	} {
		if !strings.Contains(script, want) {
			t.Errorf("helper script missing %q\nscript:\n%s", want, script)
		}
	}

	// Exotic dir -> installDirSwitch falls back to registry memory and the
	// installer is invoked with /S alone.
	exotic := buildInstallHelperScript(installer, `C:\A&B\KuGit.exe`, 4242, logPath)
	if !strings.Contains(exotic, "'/S'") {
		t.Errorf("exotic path should drop the /D= switch\nscript:\n%s", exotic)
	}
}
