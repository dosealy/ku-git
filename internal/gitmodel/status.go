// Package gitmodel holds the parsed result types that internal/gitcli
// produces from git's machine-readable output — the shapes shared with the
// frontend over the Wails bridge.
package gitmodel

// StatusEntry describes one changed/untracked/ignored path from `git status`.
type StatusEntry struct {
	Path       string `json:"path"`
	OrigPath   string `json:"origPath,omitempty"`
	IndexState byte   `json:"indexState"`
	WorkState  byte   `json:"workState"`
	Staged     bool   `json:"staged"`
	Unstaged   bool   `json:"unstaged"`
	Untracked  bool   `json:"untracked"`
	Ignored    bool   `json:"ignored"`
	Conflicted bool   `json:"conflicted"`
}

// StatusResult is the parsed result of `git status --porcelain=v2 --branch --ahead-behind -z`.
type StatusResult struct {
	Branch   string        `json:"branch"`
	Upstream string        `json:"upstream,omitempty"`
	Ahead    int           `json:"ahead"`
	Behind   int           `json:"behind"`
	Detached bool          `json:"detached"`
	Entries  []StatusEntry `json:"entries"`
}
