package updater

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
