// Package license provides feature-gating infrastructure for KuGit.
//
// The package defines two tiers:
//   - TierFree: core Git operations, sufficient for everyday use.
//   - TierPro:  advanced features (conflict resolver, worktree, blame, etc.)
//
// A global enforcement flag (Enforce) controls whether the tier is actually
// enforced. When Enforce is false (the current default), all features are
// available regardless of the active license — this is the "preview" mode
// that lets early users try everything. Flipping Enforce to true activates
// real gating: free-tier users lose access to Pro features until they
// activate a license key.
//
// Future activation flow:
//  1. User purchases → license server issues a signed key.
//  2. User enters key in the UI → ActivateLicense verifies signature.
//  3. On success, the tier is upgraded to TierPro and persisted.
//
// The verification uses Ed25519: the server holds the private key, the app
// embeds only the public key. This makes key forgery infeasible without
// the private key.
package license

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Tier represents a license level.
type Tier string

const (
	TierFree Tier = "free"
	TierPro  Tier = "pro"
)

// Feature is a string identifier for a gated capability.
type Feature string

const (
	// --- Free features ---
	FeatureClone        Feature = "clone"          // clone / add / init repositories
	FeatureCommit       Feature = "commit"         // stage, commit, amend
	FeatureBranch       Feature = "branch"         // branch create / switch / delete
	FeatureMerge        Feature = "merge"          // merge branches
	FeatureGraph        Feature = "graph"          // visual commit graph
	FeatureDiff         Feature = "diff"           // side-by-side diff viewer
	FeatureGitignore    Feature = "gitignore"      // .gitignore editor
	FeatureCredentials  Feature = "credentials"   // SSH key & credential management
	FeatureRefresh      Feature = "refresh"        // auto file-change detection

	// --- Pro features ---
	FeatureConflictResolver Feature = "conflict_resolver" // three-way merge conflict UI
	FeatureWorktree         Feature = "worktree"          // worktree management
	FeatureFileHistory      Feature = "file_history"      // file history & blame
	FeatureWordDiff         Feature = "word_diff"         // word-level diff highlighting
	FeatureCompareCommits   Feature = "compare_commits"   // compare any two commits
	FeatureInteractiveRebase Feature = "interactive_rebase" // drag-and-drop rebase (future)
)

// tierFeatures maps each tier to the set of features it includes.
// Pro is a superset of Free.
var tierFeatures = map[Tier]map[Feature]bool{
	TierFree: {
		FeatureClone:       true,
		FeatureCommit:      true,
		FeatureBranch:      true,
		FeatureMerge:       true,
		FeatureGraph:       true,
		FeatureDiff:        true,
		FeatureGitignore:   true,
		FeatureCredentials: true,
		FeatureRefresh:     true,
	},
	TierPro: {
		// All free features
		FeatureClone:       true,
		FeatureCommit:      true,
		FeatureBranch:      true,
		FeatureMerge:       true,
		FeatureGraph:       true,
		FeatureDiff:        true,
		FeatureGitignore:   true,
		FeatureCredentials: true,
		FeatureRefresh:     true,
		// Pro-only features
		FeatureConflictResolver:  true,
		FeatureWorktree:          true,
		FeatureFileHistory:       true,
		FeatureWordDiff:          true,
		FeatureCompareCommits:    true,
		FeatureInteractiveRebase: true,
	},
}

// AllFeatures returns the complete list of defined features, ordered by
// tier (free first, then pro). Used by the frontend to render feature lists.
func AllFeatures() []Feature {
	return []Feature{
		FeatureClone, FeatureCommit, FeatureBranch, FeatureMerge,
		FeatureGraph, FeatureDiff, FeatureGitignore, FeatureCredentials,
		FeatureRefresh,
		FeatureConflictResolver, FeatureWorktree, FeatureFileHistory,
		FeatureWordDiff, FeatureCompareCommits, FeatureInteractiveRebase,
	}
}

// ProFeatures returns only the features that require a Pro license.
func ProFeatures() []Feature {
	return []Feature{
		FeatureConflictResolver, FeatureWorktree, FeatureFileHistory,
		FeatureWordDiff, FeatureCompareCommits, FeatureInteractiveRebase,
	}
}

// IsProFeature reports whether a feature requires a Pro license.
func IsProFeature(f Feature) bool {
	return tierFeatures[TierFree][f] == false
}

// Enforce controls whether feature gating is active. When false (default),
// all features are available regardless of license tier — this is the
// "preview" mode for early users. Set to true to activate real gating.
//
// This is a package-level switch so it can be toggled in a single place
// when the product is ready to monetize. The intended usage:
//
//	// To start enforcing licenses:
//	license.Enforce = true
//
// In the current build this is always false.
var Enforce = false

// License represents a verified license key's decoded payload.
type License struct {
	Tier      Tier       `json:"tier"`
	Email     string     `json:"email"`
	ExpiresAt time.Time  `json:"expiresAt"`
	MachineID string     `json:"machineId,omitempty"`
	Key       string     `json:"-"`        // raw key string, never serialized
}

// IsValid reports whether the license is within its validity period.
func (l *License) IsValid() bool {
	if l == nil {
		return false
	}
	return l.Tier != "" && (l.ExpiresAt.IsZero() || time.Now().Before(l.ExpiresAt))
}

// FeatureFlags is the frontend-facing map of feature → enabled.
type FeatureFlags struct {
	Tier    Tier                `json:"tier"`
	Flags   map[Feature]bool    `json:"flags"`
	Enforce bool                `json:"enforce"`
}

// Manager holds the current license state and provides feature queries.
// It is safe for concurrent use.
type Manager struct {
	mu          sync.RWMutex
	current     *License
	pendingKey  string            // key read from disk, not yet cryptographically verified
	pubKey      ed25519.PublicKey // nil = no key verification (activation disabled)
	storagePath string            // where license key is persisted
}

// NewManager creates a Manager. storagePath is where the license key file
// will be written/read (typically next to the app config). A zero-length
// path disables persistence.
func NewManager(storagePath string) *Manager {
	m := &Manager{storagePath: storagePath}
	m.loadFromDisk()
	return m
}

// Tier returns the current license tier. Returns TierFree if no valid
// license is active or enforcement is off (all features available).
func (m *Manager) Tier() Tier {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.current != nil && m.current.IsValid() {
		return m.current.Tier
	}
	return TierFree
}

// HasFeature reports whether the given feature is available. When Enforce
// is false, all features are available. When true, the feature must be
// included in the current tier's feature set.
func (m *Manager) HasFeature(f Feature) bool {
	if !Enforce {
		return true
	}
	tier := m.Tier()
	return tierFeatures[tier][f]
}

// GetFeatureFlags returns a complete flags map for the frontend. The
// frontend calls this once on startup and caches the result.
func (m *Manager) GetFeatureFlags() FeatureFlags {
	m.mu.RLock()
	defer m.mu.RUnlock()

	tier := TierFree
	if m.current != nil && m.current.IsValid() {
		tier = m.current.Tier
	}

	flags := make(map[Feature]bool, len(AllFeatures()))
	for _, f := range AllFeatures() {
		if !Enforce {
			flags[f] = true
		} else {
			flags[f] = tierFeatures[tier][f]
		}
	}

	return FeatureFlags{
		Tier:    tier,
		Flags:   flags,
		Enforce: Enforce,
	}
}

// ActivateLicense verifies a license key string and, if valid, stores it
// as the active license. Returns the decoded License on success.
//
// Key format (planned): "FG-PRO-{UUID}-{base64(Ed25519 signature)}"
// The signature covers "{email}|{tier}|{expiresAt unix}|{machineId}".
//
// When no public key is configured (pubKey == nil), activation is not
// yet available and ErrActivationDisabled is returned. This keeps the
// flow ready but inert until the product launches paid plans.
func (m *Manager) ActivateLicense(key string) (*License, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.pubKey == nil {
		return nil, ErrActivationDisabled
	}

	key = strings.TrimSpace(key)
	if key == "" {
		return nil, ErrInvalidKey
	}

	lic, err := parseAndVerify(key, m.pubKey)
	if err != nil {
		return nil, fmt.Errorf("license activation failed: %w", err)
	}

	m.current = lic
	if m.storagePath != "" {
		_ = m.saveToDisk(key)
	}
	return lic, nil
}

// SetPublicKey configures the Ed25519 public key used for license
// verification. Call this during Startup when the product is ready to
// accept license keys. Any key restored from disk by loadFromDisk is
// (re)verified against this key now — an unverifiable key grants nothing.
func (m *Manager) SetPublicKey(pub ed25519.PublicKey) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.pubKey = pub
	if m.pendingKey != "" && pub != nil {
		if lic, err := parseAndVerify(m.pendingKey, pub); err == nil {
			m.current = lic
		}
		m.pendingKey = ""
	}
}

// ClearLicense removes the active license (sign-out / reset).
func (m *Manager) ClearLicense() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.current = nil
	if m.storagePath != "" {
		_ = os.Remove(m.storagePath)
	}
}

// --- errors ---

var (
	ErrActivationDisabled = errors.New("license activation is not yet available")
	ErrInvalidKey         = errors.New("invalid license key format")
	ErrSignatureInvalid   = errors.New("license key signature verification failed")
	ErrExpired            = errors.New("license key has expired")
)

// --- key parsing (future use) ---

// parseAndVerify decodes a license key and verifies its Ed25519 signature.
// Key format: "FG-{TIER}-{UUID}-{base64url(signature)}"
// The signature covers: "{email}|{tier}|{expiresUnix}|{machineId}"
//
// NOTE: This is intentionally a stub that returns ErrInvalidKey until
// SetPublicKey is called with a real public key. The actual parsing logic
// is ready and will be enabled when the product launches paid plans.
func parseAndVerify(key string, pub ed25519.PublicKey) (*License, error) {
	parts := strings.SplitN(key, "-", 4)
	if len(parts) < 4 || parts[0] != "FG" {
		return nil, ErrInvalidKey
	}

	tier := Tier(strings.ToLower(parts[1]))
	if tier != TierPro && tier != TierFree {
		return nil, ErrInvalidKey
	}

	// UUID is parts[2]; signature is parts[3]
	sig, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil {
		return nil, ErrInvalidKey
	}

	if len(pub) != ed25519.PublicKeySize {
		return nil, ErrActivationDisabled
	}
	if len(sig) != ed25519.SignatureSize {
		return nil, ErrSignatureInvalid
	}

	// The signed message is the canonical key body: everything up to (and
	// not including) the trailing signature segment. The license server
	// signs exactly this string. Fail closed on any mismatch — never
	// return a usable License without a valid signature.
	//
	// TODO: once the key carries a payload section (email, expiry,
	// machineId), parse it here and fold those fields into both the
	// verified message and the returned License.
	msg := parts[0] + "-" + parts[1] + "-" + parts[2]
	if !ed25519.Verify(pub, []byte(msg), sig) {
		return nil, ErrSignatureInvalid
	}

	return &License{
		Tier: tier,
		Key:  key,
	}, nil
}

// --- persistence ---

// licenseFile is the filename for the persisted license key.
const licenseFile = "license.key"

func (m *Manager) loadFromDisk() {
	if m.storagePath == "" {
		return
	}
	path := filepath.Join(m.storagePath, licenseFile)
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	key := strings.TrimSpace(string(data))
	if key == "" {
		return
	}
	// Do NOT trust the tier encoded in the key yet: the file is
	// user-writable, so believing "FG-PRO-..." on sight would let anyone
	// self-upgrade by editing license.key. Stash it and let SetPublicKey
	// verify the Ed25519 signature before it grants anything.
	m.pendingKey = key
}

func (m *Manager) saveToDisk(key string) error {
	path := filepath.Join(m.storagePath, licenseFile)
	return os.WriteFile(path, []byte(key), 0600)
}

// --- JSON helpers for frontend ---

// MarshalJSON for FeatureFlags ensures the flags map uses string keys
// (JSON requirement) while keeping the typed Go API.
func (f FeatureFlags) MarshalJSON() ([]byte, error) {
	type alias struct {
		Tier    string            `json:"tier"`
		Flags   map[string]bool   `json:"flags"`
		Enforce bool              `json:"enforce"`
	}
	a := alias{
		Tier:    string(f.Tier),
		Flags:   make(map[string]bool, len(f.Flags)),
		Enforce: f.Enforce,
	}
	for k, v := range f.Flags {
		a.Flags[string(k)] = v
	}
	return json.Marshal(a)
}
