package gitcli

import "testing"

func TestParseProgressLine(t *testing.T) {
	cases := []struct {
		name        string
		line        string
		wantPhase   string
		wantPercent int
		wantOK      bool
	}{
		{"receiving", "Receiving objects:  45% (450/1000)", "Receiving objects", 45, true},
		{"resolving deltas", "Resolving deltas: 100% (10/10), done.", "Resolving deltas", 100, true},
		{"compressing", "Compressing objects:   3% (1/30)", "Compressing objects", 3, true},
		{"remote prefixed", "remote: Compressing objects:  50% (5/10)", "Compressing objects", 50, true},
		{"no percent", "remote: Enumerating objects: 5, done.", "", 0, false},
		{"summary line", "Total 10 (delta 0), reused 0 (delta 0)", "", 0, false},
		{"empty", "", "", 0, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			phase, percent, ok := ParseProgressLine(c.line)
			if ok != c.wantOK {
				t.Fatalf("ok = %v, want %v", ok, c.wantOK)
			}
			if !ok {
				return
			}
			if phase != c.wantPhase {
				t.Errorf("phase = %q, want %q", phase, c.wantPhase)
			}
			if percent != c.wantPercent {
				t.Errorf("percent = %d, want %d", percent, c.wantPercent)
			}
		})
	}
}
