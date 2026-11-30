package gitmodel

// DiffLineType classifies a single rendered line of a unified diff.
type DiffLineType string

const (
	DiffLineContext DiffLineType = "context"
	DiffLineAdd     DiffLineType = "add"
	DiffLineDel     DiffLineType = "del"
)

// DiffLine is one line within a hunk, with both old/new line numbers so the
// frontend can render side-by-side or unified without recomputing offsets.
type DiffLine struct {
	Type      DiffLineType `json:"type"`
	Content   string       `json:"content"`
	OldLineNo int          `json:"oldLineNo,omitempty"`
	NewLineNo int          `json:"newLineNo,omitempty"`
}

// Hunk is one @@ -a,b +c,d @@ block of a unified diff.
type Hunk struct {
	OldStart int        `json:"oldStart"`
	OldLines int        `json:"oldLines"`
	NewStart int        `json:"newStart"`
	NewLines int        `json:"newLines"`
	Header   string     `json:"header"`
	Lines    []DiffLine `json:"lines"`
}

// FileDiff is the parsed result of a `git diff` invocation scoped to one path.
type FileDiff struct {
	PatchID string `json:"patchId,omitempty"`
	Path    string `json:"path"`
	Binary  bool   `json:"binary"`
	Hunks   []Hunk `json:"hunks"`
}
