package gitcli

import (
	"fmt"
	"strings"

	"fast-git/internal/gitmodel"
)

// ParseStatus parses the output of
// `git status --porcelain=v2 --branch --ahead-behind -z`.
//
// Porcelain v2 is used (rather than v1 or plain `git status`) because it has
// stable typed record prefixes and explicit XY state codes; -z NUL-terminates
// records so paths containing spaces/unicode parse safely, and
// --branch --ahead-behind gets upstream tracking info in the same call.
func ParseStatus(output []byte) (*gitmodel.StatusResult, error) {
	// Entries starts non-nil so a clean repo (no entries appended) still
	// serializes to JSON "[]" rather than "null" — the frontend indexes
	// into this array unconditionally.
	result := &gitmodel.StatusResult{Entries: []gitmodel.StatusEntry{}}
	records := splitNul(output)

	for i := 0; i < len(records); i++ {
		rec := records[i]
		switch {
		case rec == "":
			continue
		case strings.HasPrefix(rec, "# branch.head "):
			head := strings.TrimPrefix(rec, "# branch.head ")
			if head == "(detached)" {
				result.Detached = true
			} else {
				result.Branch = head
			}
		case strings.HasPrefix(rec, "# branch.upstream "):
			result.Upstream = strings.TrimPrefix(rec, "# branch.upstream ")
		case strings.HasPrefix(rec, "# branch.ab "):
			fmt.Sscanf(strings.TrimPrefix(rec, "# branch.ab "), "+%d -%d", &result.Ahead, &result.Behind)
		case strings.HasPrefix(rec, "# "):
			// other header lines (branch.oid, etc.) — not needed yet
		case strings.HasPrefix(rec, "1 "):
			entry, err := parseOrdinaryEntry(rec)
			if err != nil {
				return nil, fmt.Errorf("parsing status entry %q: %w", rec, err)
			}
			result.Entries = append(result.Entries, entry)
		case strings.HasPrefix(rec, "2 "):
			entry, err := parseRenameEntry(rec)
			if err != nil {
				return nil, fmt.Errorf("parsing status rename entry %q: %w", rec, err)
			}
			i++
			if i < len(records) {
				entry.OrigPath = records[i]
			}
			result.Entries = append(result.Entries, entry)
		case strings.HasPrefix(rec, "u "):
			entry, err := parseUnmergedEntry(rec)
			if err != nil {
				return nil, fmt.Errorf("parsing status unmerged entry %q: %w", rec, err)
			}
			result.Entries = append(result.Entries, entry)
		case strings.HasPrefix(rec, "? "):
			result.Entries = append(result.Entries, gitmodel.StatusEntry{Path: rec[2:], Untracked: true})
		case strings.HasPrefix(rec, "! "):
			result.Entries = append(result.Entries, gitmodel.StatusEntry{Path: rec[2:], Ignored: true})
		}
	}

	return result, nil
}

// splitNul splits NUL-terminated records, dropping the trailing empty
// element left by the final terminator.
func splitNul(output []byte) []string {
	s := strings.TrimSuffix(string(output), "\x00")
	if s == "" {
		return nil
	}
	return strings.Split(s, "\x00")
}

func parseOrdinaryEntry(rec string) (gitmodel.StatusEntry, error) {
	// "1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>"
	fields := strings.SplitN(rec, " ", 9)
	if len(fields) != 9 {
		return gitmodel.StatusEntry{}, fmt.Errorf("expected 9 fields, got %d", len(fields))
	}
	return entryFromXY(fields[1], fields[8]), nil
}

func parseRenameEntry(rec string) (gitmodel.StatusEntry, error) {
	// "2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>" (origPath follows as its own NUL record)
	fields := strings.SplitN(rec, " ", 10)
	if len(fields) != 10 {
		return gitmodel.StatusEntry{}, fmt.Errorf("expected 10 fields, got %d", len(fields))
	}
	return entryFromXY(fields[1], fields[9]), nil
}

func parseUnmergedEntry(rec string) (gitmodel.StatusEntry, error) {
	// "u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>"
	fields := strings.SplitN(rec, " ", 11)
	if len(fields) != 11 {
		return gitmodel.StatusEntry{}, fmt.Errorf("expected 11 fields, got %d", len(fields))
	}
	entry := entryFromXY(fields[1], fields[10])
	entry.Conflicted = true
	return entry, nil
}

func entryFromXY(xy, path string) gitmodel.StatusEntry {
	entry := gitmodel.StatusEntry{Path: path}
	if len(xy) == 2 {
		entry.IndexState = xy[0]
		entry.WorkState = xy[1]
		entry.Staged = xy[0] != '.'
		entry.Unstaged = xy[1] != '.'
	}
	return entry
}
