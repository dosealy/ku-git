package gitmodel

// Commit is the rich metadata for one commit (phase B of the two-phase log
// load — see internal/gitcli/log.go).
type Commit struct {
	SHA         string   `json:"sha"`
	ParentSHAs  []string `json:"parentShas"`
	Author      string   `json:"author"`
	AuthorEmail string   `json:"authorEmail"`
	AuthorDate  string   `json:"authorDate"` // ISO 8601
	Subject     string   `json:"subject"`
	Body        string   `json:"body,omitempty"`
}

// FileStat is one file's change summary within a commit (from --numstat).
type FileStat struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Deleted int    `json:"deleted"`
	Binary  bool   `json:"binary"`
}

// CommitDetail is a single commit's full metadata plus its changed-file list,
// for the commit detail panel.
type CommitDetail struct {
	Commit Commit     `json:"commit"`
	Files  []FileStat `json:"files"`
}
