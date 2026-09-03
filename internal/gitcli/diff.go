package gitcli

import (
	"fmt"
	"strconv"
	"strings"

	"fast-git/internal/gitmodel"
)

// ParseDiff parses the output of a unified `git diff` invocation scoped to a
// single path (e.g. `git diff --no-color -U3 -- <path>` or the --cached
// variant). MVP is line-level only, so this just classifies each line as
// context/add/del for rendering — no hunk-level staging.
func ParseDiff(path string, output []byte) *gitmodel.FileDiff {
	result := &gitmodel.FileDiff{Path: path}
	lines := strings.Split(string(output), "\n")

	var current *gitmodel.Hunk
	oldLine, newLine := 0, 0

	for _, line := range lines {
		switch {
		case strings.HasPrefix(line, "Binary files ") && strings.HasSuffix(line, "differ"):
			result.Binary = true
		case strings.HasPrefix(line, "@@ "):
			hunk, err := parseHunkHeader(line)
			if err != nil {
				continue
			}
			result.Hunks = append(result.Hunks, hunk)
			current = &result.Hunks[len(result.Hunks)-1]
			oldLine = hunk.OldStart
			newLine = hunk.NewStart
		case current == nil:
			// preamble: "diff --git", "index ...", "---", "+++" — not needed for rendering
			continue
		case strings.HasPrefix(line, "+"):
			current.Lines = append(current.Lines, gitmodel.DiffLine{
				Type: gitmodel.DiffLineAdd, Content: line[1:], NewLineNo: newLine,
			})
			newLine++
		case strings.HasPrefix(line, "-"):
			current.Lines = append(current.Lines, gitmodel.DiffLine{
				Type: gitmodel.DiffLineDel, Content: line[1:], OldLineNo: oldLine,
			})
			oldLine++
		case strings.HasPrefix(line, " "):
			current.Lines = append(current.Lines, gitmodel.DiffLine{
				Type: gitmodel.DiffLineContext, Content: line[1:], OldLineNo: oldLine, NewLineNo: newLine,
			})
			oldLine++
			newLine++
		case line == "\\ No newline at end of file":
			// trailing marker, not a content line — ignore
		}
	}

	return result
}

// parseHunkHeader parses "@@ -oldStart,oldLines +newStart,newLines @@ optional section heading".
func parseHunkHeader(line string) (gitmodel.Hunk, error) {
	rest := strings.TrimPrefix(line, "@@ ")
	end := strings.Index(rest, " @@")
	if end == -1 {
		return gitmodel.Hunk{}, fmt.Errorf("malformed hunk header: %q", line)
	}
	ranges := strings.Fields(rest[:end])
	if len(ranges) != 2 {
		return gitmodel.Hunk{}, fmt.Errorf("malformed hunk ranges: %q", line)
	}

	oldStart, oldLines, err := parseRange(ranges[0], "-")
	if err != nil {
		return gitmodel.Hunk{}, err
	}
	newStart, newLines, err := parseRange(ranges[1], "+")
	if err != nil {
		return gitmodel.Hunk{}, err
	}

	return gitmodel.Hunk{
		OldStart: oldStart,
		OldLines: oldLines,
		NewStart: newStart,
		NewLines: newLines,
		Header:   strings.TrimSpace(line[end+3:]),
	}, nil
}

func parseRange(field, prefix string) (start, count int, err error) {
	field = strings.TrimPrefix(field, prefix)
	parts := strings.SplitN(field, ",", 2)
	start, err = strconv.Atoi(parts[0])
	if err != nil {
		return 0, 0, fmt.Errorf("parsing range %q: %w", field, err)
	}
	count = 1
	if len(parts) == 2 {
		count, err = strconv.Atoi(parts[1])
		if err != nil {
			return 0, 0, fmt.Errorf("parsing range %q: %w", field, err)
		}
	}
	return start, count, nil
}
