package gitcli

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"kugit/internal/i18n"
)

// CredentialEntry is one stored credential, keyed by host (protocol
// optional). Password is DPAPI-encrypted at rest (see
// credentials_windows.go): the JSON file alone is useless to another
// user/machine, and never leaves the user's config directory.
type CredentialEntry struct {
	Protocol string `json:"protocol,omitempty"` // "https"/"http"; empty = match any
	Host     string `json:"host"`
	Username string `json:"username"`
	Password string `json:"password"` // DPAPI-encrypted, base64
}

// CredentialInfo is the frontend-safe view of an entry (no secret).
type CredentialInfo struct {
	Protocol string `json:"protocol,omitempty"`
	Host     string `json:"host"`
	Username string `json:"username"`
}

// credentialsFile returns the store path. It intentionally shares the
// KUGIT_CONFIG_DIR override (and the default <user-config>/kugit
// location) with appstate, so test runs get an isolated store too.
func credentialsFile() (string, error) {
	dir := os.Getenv("KUGIT_CONFIG_DIR")
	if dir == "" {
		var err error
		dir, err = os.UserConfigDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(dir, "kugit")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(dir, "credentials.json"), nil
}

type credentialStore struct {
	Credentials []CredentialEntry `json:"credentials"`
}

// loadCredentials reads the store; a missing file is an empty store.
func loadCredentials() (credentialStore, error) {
	path, err := credentialsFile()
	if err != nil {
		return credentialStore{}, err
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return credentialStore{}, nil
	}
	if err != nil {
		return credentialStore{}, err
	}
	var store credentialStore
	if err := json.Unmarshal(data, &store); err != nil {
		return credentialStore{}, i18n.Newf("git.credential.store_corrupted", err, "")
	}
	return store, nil
}

// saveCredentialsWrite writes atomically (temp file + rename) so a
// concurrent reader - or a crash mid-write - never sees a half-written
// store. The credentials helper runs as its own process, so file-level
// atomicity is the only cross-process guarantee we get.
func saveCredentialsWrite(store credentialStore) error {
	path, err := credentialsFile()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// entryMatches reports whether entry answers a query for
// protocol+host. An entry without protocol matches any protocol
// (forward-compatible with e.g. a store written by an older version).
func entryMatches(e CredentialEntry, protocol, host string) bool {
	if e.Host != host {
		return false
	}
	if e.Protocol != "" && protocol != "" && e.Protocol != protocol {
		return false
	}
	return true
}

// SaveCredential encrypts password (DPAPI) and upserts the entry for
// host, replacing any existing entry for the same host+username.
func SaveCredential(protocol, host, username, password string) error {
	if host == "" {
		return i18n.New("git.credential.host_empty")
	}
	// The git credential helper protocol is line-based ("key=value\n").
	// A newline or NUL in any field would let a stored value inject
	// extra protocol lines (a spoofed host/path/url) when we echo the
	// credential back on `get`. Reject them at the door.
	for _, f := range []struct{ name, v string }{
		{"protocol", protocol}, {"host", host}, {"username", username}, {"password", password},
	} {
		if strings.ContainsAny(f.v, "\x00\n\r") {
			return i18n.Newf("git.credential.field_invalid_chars", errors.New(f.name), "")
		}
	}
	enc, err := encryptSecret(password)
	if err != nil {
		return i18n.Newf("git.credential.encrypt_failed", err, "")
	}
	store, err := loadCredentials()
	if err != nil {
		return err
	}
	entry := CredentialEntry{Protocol: protocol, Host: host, Username: username, Password: enc}
	replaced := false
	for i := range store.Credentials {
		if entryMatches(store.Credentials[i], protocol, host) && store.Credentials[i].Username == username {
			store.Credentials[i] = entry
			replaced = true
			break
		}
	}
	if !replaced {
		store.Credentials = append(store.Credentials, entry)
	}
	return saveCredentialsWrite(store)
}

// LookupCredential decrypts and returns the stored credential for
// host. ok=false when nothing is stored.
func LookupCredential(protocol, host string) (username, password string, ok bool, err error) {
	store, err := loadCredentials()
	if err != nil {
		return "", "", false, err
	}
	for _, e := range store.Credentials {
		if entryMatches(e, protocol, host) {
			plain, derr := decryptSecret(e.Password)
			if derr != nil {
				return "", "", false, i18n.Newf("git.credential.decrypt_failed", derr, "")
			}
			return e.Username, plain, true, nil
		}
	}
	return "", "", false, nil
}

// DeleteCredential removes every entry matching protocol+host (an
// empty protocol removes all protocols for the host). Returns whether
// anything was removed.
func DeleteCredential(protocol, host string) (bool, error) {
	store, err := loadCredentials()
	if err != nil {
		return false, err
	}
	kept := store.Credentials[:0]
	removed := false
	for _, e := range store.Credentials {
		if entryMatches(e, protocol, host) {
			removed = true
			continue
		}
		kept = append(kept, e)
	}
	if !removed {
		return false, nil
	}
	store.Credentials = kept
	return true, saveCredentialsWrite(store)
}

// ListCredentialInfos lists entries without secrets for the
// management dialog.
func ListCredentialInfos() ([]CredentialInfo, error) {
	store, err := loadCredentials()
	if err != nil {
		return nil, err
	}
	out := make([]CredentialInfo, 0, len(store.Credentials))
	for _, e := range store.Credentials {
		out = append(out, CredentialInfo{Protocol: e.Protocol, Host: e.Host, Username: e.Username})
	}
	return out, nil
}

// --- git credential helper protocol ---
//
// git invokes `<helper> get|store|erase` and speaks a line protocol on
// stdin/stdout: "key=value" lines terminated by a blank line (or EOF).
// Keys we care about: protocol, host, username, password. On `get` we
// print username/password for stdout when we have them; `store` saves
// the provided credential (git calls it after a *successful* auth, so
// credentials captured by other helpers/GCM flow into our store too);
// `erase` removes ours (git calls it when auth with a helper-supplied
// credential failed - built-in invalidation of stale secrets).
//
// See RunCredentialHelper for the CLI entry point wiring in main.go.

// readCredentialRequest parses stdin until blank line / EOF. Uses a
// bufio.Reader (not Scanner) so an unusually long value — a long-lived
// PAT, a signed JWT used as a password — isn't silently truncated at
// Scanner's 64KiB token limit. Total input is still bounded.
func readCredentialRequest(r io.Reader) map[string]string {
	kv := map[string]string{}
	br := bufio.NewReader(io.LimitReader(r, 1<<20)) // 1 MiB hard cap
	for {
		line, err := br.ReadString('\n')
		line = strings.TrimRight(line, "\r\n")
		if line == "" {
			break // blank line terminates the request (or EOF with no data)
		}
		if k, v, ok := strings.Cut(line, "="); ok {
			kv[k] = v
		}
		if err != nil {
			break // EOF or read error after consuming the final line
		}
	}
	return kv
}

// RunCredentialHelper implements the git credential helper protocol
// for op ("get", "store", "erase"). It is what main.go dispatches to
// when git re-invokes our own executable as a helper; errors are
// returned as process stderr / exit code by the caller.
func RunCredentialHelper(op string) error {
	kv := readCredentialRequest(os.Stdin)
	host := kv["host"]
	protocol := kv["protocol"]
	switch op {
	case "get":
		username, password, ok, err := LookupCredential(protocol, host)
		if err != nil {
			return err
		}
		if ok {
			// Guard against a legacy store entry (written before
			// SaveCredential rejected control chars) smuggling extra
			// protocol lines back to git.
			if strings.ContainsAny(username, "\x00\n\r") || strings.ContainsAny(password, "\x00\n\r") {
				return fmt.Errorf("stored credential contains invalid control characters; rejected")
			}
			fmt.Printf("username=%s\n", username)
			fmt.Printf("password=%s\n", password)
		}
		// Printing nothing means "no credential"; git moves on to the
		// next helper in the chain (typically GCM) or fails with a
		// terminal-prompt error, which our auth:failed event catches.
		return nil
	case "store":
		if host == "" || kv["username"] == "" {
			// git only invokes store with a complete credential; a
			// partial one is nothing to persist.
			return nil
		}
		return SaveCredential(protocol, host, kv["username"], kv["password"])
	case "erase":
		if host == "" {
			return nil
		}
		_, err := DeleteCredential(protocol, host)
		return err
	default:
		return fmt.Errorf("unknown credential helper operation: %s", op)
	}
}
