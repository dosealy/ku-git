package license

import (
	"testing"
	"time"
)

func TestTierFeatures(t *testing.T) {
	// Pro should be a superset of Free
	for f := range tierFeatures[TierFree] {
		if !tierFeatures[TierPro][f] {
			t.Errorf("Pro tier missing free feature %s", f)
		}
	}
}

func TestIsProFeature(t *testing.T) {
	if IsProFeature(FeatureConflictResolver) == false {
		t.Error("conflict_resolver should be a pro feature")
	}
	if IsProFeature(FeatureClone) == true {
		t.Error("clone should not be a pro feature")
	}
}

func TestHasFeatureNotEnforcing(t *testing.T) {
	m := NewManager("")
	// Enforce is false by default → all features available
	if !m.HasFeature(FeatureConflictResolver) {
		t.Error("all features should be available when Enforce is false")
	}
	if !m.HasFeature(FeatureClone) {
		t.Error("free features should be available when Enforce is false")
	}
}

func TestHasFeatureEnforcingFreeTier(t *testing.T) {
	original := Enforce
	Enforce = true
	defer func() { Enforce = original }()

	m := NewManager("") // no license → free tier

	if !m.HasFeature(FeatureClone) {
		t.Error("free tier should have clone")
	}
	if m.HasFeature(FeatureConflictResolver) {
		t.Error("free tier should NOT have conflict_resolver when enforcing")
	}
}

func TestHasFeatureEnforcingProTier(t *testing.T) {
	original := Enforce
	Enforce = true
	defer func() { Enforce = original }()

	m := NewManager("")
	m.current = &License{Tier: TierPro, ExpiresAt: time.Now().Add(24 * time.Hour)}

	if !m.HasFeature(FeatureConflictResolver) {
		t.Error("pro tier should have conflict_resolver")
	}
	if !m.HasFeature(FeatureClone) {
		t.Error("pro tier should have clone")
	}
}

func TestGetFeatureFlagsNotEnforcing(t *testing.T) {
	m := NewManager("")
	flags := m.GetFeatureFlags()

	if flags.Tier != TierFree {
		t.Errorf("expected free tier, got %s", flags.Tier)
	}
	if flags.Enforce != false {
		t.Error("Enforce should be false by default")
	}
	for _, f := range AllFeatures() {
		if !flags.Flags[f] {
			t.Errorf("feature %s should be enabled when not enforcing", f)
		}
	}
}

func TestGetFeatureFlagsEnforcing(t *testing.T) {
	original := Enforce
	Enforce = true
	defer func() { Enforce = original }()

	m := NewManager("")
	flags := m.GetFeatureFlags()

	if flags.Tier != TierFree {
		t.Errorf("expected free tier, got %s", flags.Tier)
	}
	// Free features should be true
	if !flags.Flags[FeatureClone] {
		t.Error("clone should be enabled for free tier")
	}
	// Pro features should be false
	if flags.Flags[FeatureConflictResolver] {
		t.Error("conflict_resolver should be disabled for free tier when enforcing")
	}
}

func TestLicenseValidity(t *testing.T) {
	// Nil license
	var nilLic *License
	if nilLic.IsValid() {
		t.Error("nil license should not be valid")
	}

	// Expired license
	expired := &License{Tier: TierPro, ExpiresAt: time.Now().Add(-time.Hour)}
	if expired.IsValid() {
		t.Error("expired license should not be valid")
	}

	// Valid license with future expiry
	valid := &License{Tier: TierPro, ExpiresAt: time.Now().Add(24 * time.Hour)}
	if !valid.IsValid() {
		t.Error("license with future expiry should be valid")
	}

	// Valid license with zero expiry (perpetual)
	perp := &License{Tier: TierPro}
	if !perp.IsValid() {
		t.Error("license with zero expiry should be valid (perpetual)")
	}
}

func TestClearLicense(t *testing.T) {
	m := NewManager("")
	m.current = &License{Tier: TierPro}
	m.ClearLicense()
	if m.Tier() != TierFree {
		t.Error("tier should be free after clearing license")
	}
}

func TestProFeaturesList(t *testing.T) {
	features := ProFeatures()
	if len(features) == 0 {
		t.Error("ProFeatures should not be empty")
	}
	for _, f := range features {
		if !IsProFeature(f) {
			t.Errorf("%s should be a pro feature", f)
		}
	}
}
