package gitcli

import (
	"context"
	"strconv"
	"strings"

	"kugit/internal/gitmodel"
)

// CommitNode is one line of the topology-only walk: sha + parent shas, in
// strict topological order (children before parents) — the shape
// internal/graph.Layout consumes.
type CommitNode struct {
	SHA     string
	Parents []string
}

// RevListTopology walks up to maxCount commits reachable from any ref
// (--all), returning just sha+parents — cheap and enough to compute the
// commit graph's lane layout without paying for full commit metadata.
// maxCount <= 0 means unbounded.
func (r *Runner) RevListTopology(ctx context.Context, dir string, maxCount int) ([]CommitNode, error) {
	args := []string{"rev-list", "--date-order", "--parents", "--all"}
	if maxCount > 0 {
		args = append(args, "-n", strconv.Itoa(maxCount))
	}
	res, err := r.Run(ctx, dir, args...)
	if err != nil {
		return nil, err
	}

	nodes := []CommitNode{}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		node := CommitNode{SHA: fields[0]}
		if len(fields) > 1 {
			node.Parents = fields[1:]
		}
		nodes = append(nodes, node)
	}
	return nodes, nil
}

// maxSearchResults caps how many matching commits SearchCommits returns, so a
// one-letter query on a huge repo can't ship a six-figure SHA list over IPC.
const maxSearchResults = 5000

// SearchCommits returns the SHAs (newest first, de-duplicated) of commits
// reachable from any ref whose message (subject or body) or author (name or
// email) contains query, case-insensitively and as a plain string, not a
// regex. git does the matching, so it covers the whole history instead of
// just the rows the UI has loaded details for.
//
// --grep and --author are ANDed when given together, so they run as two
// separate git calls and the results are merged. The pattern is attached to
// its flag with "=", so a query starting with "-" can never be read as an
// option.
func (r *Runner) SearchCommits(ctx context.Context, dir, query string) ([]string, error) {
	if query == "" || strings.ContainsAny(query, "\x00\r\n") {
		return []string{}, nil
	}
	seen := map[string]struct{}{}
	out := []string{}
	for _, flag := range []string{"--grep=", "--author="} {
		res, err := r.Run(ctx, dir, "log", "--all", "--fixed-strings", "--regexp-ignore-case",
			"--format=%H", "--max-count="+strconv.Itoa(maxSearchResults), flag+query)
		if err != nil {
			return nil, err
		}
		for _, sha := range strings.Fields(string(res.Stdout)) {
			if _, dup := seen[sha]; dup {
				continue
			}
			seen[sha] = struct{}{}
			out = append(out, sha)
		}
	}
	return out, nil
}

// unitSep/recordSep delimit fields/records in the --format output below.
// Control characters, so they can't collide with ordinary commit message text.
const (
	unitSep   = "\x1f"
	recordSep = "\x1e"
)

// LogDetails fetches rich metadata (author/date/subject/body) for exactly
// the given shas, in the given order — the phase-B, viewport-scoped half of
// the two-phase log load. `--no-walk=unsorted` tells git to just describe
// these commits without re-walking history or reordering them.
func (r *Runner) LogDetails(ctx context.Context, dir string, shas []string) ([]gitmodel.Commit, error) {
	commits := []gitmodel.Commit{}
	if len(shas) == 0 {
		return commits, nil
	}
	format := "%H" + unitSep + "%P" + unitSep + "%an" + unitSep + "%ae" + unitSep + "%ad" + unitSep + "%s" + unitSep + "%b" + recordSep
	args := append([]string{"log", "--no-walk=unsorted", "--date=iso-strict", "--format=" + format}, shas...)

	res, err := r.Run(ctx, dir, args...)
	if err != nil {
		return nil, err
	}

	for _, record := range strings.Split(string(res.Stdout), recordSep) {
		record = strings.Trim(record, "\n")
		if record == "" {
			continue
		}
		fields := strings.Split(record, unitSep)
		if len(fields) != 7 {
			continue
		}
		parents := []string{}
		if fields[1] != "" {
			parents = strings.Fields(fields[1])
		}
		commits = append(commits, gitmodel.Commit{
			SHA:         fields[0],
			ParentSHAs:  parents,
			Author:      fields[2],
			AuthorEmail: fields[3],
			AuthorDate:  fields[4],
			Subject:     fields[5],
			Body:        strings.TrimSpace(fields[6]),
		})
	}
	return commits, nil
}

// CommitDetail fetches one commit's full metadata plus its changed-file
// stats (added/deleted line counts, relative to its first parent).
func (r *Runner) CommitDetail(ctx context.Context, dir, sha string) (*gitmodel.CommitDetail, error) {
	commits, err := r.LogDetails(ctx, dir, []string{sha})
	if err != nil {
		return nil, err
	}
	if len(commits) == 0 {
		return nil, nil
	}

	res, err := r.Run(ctx, dir, "show", "--numstat", "--format=", sha)
	if err != nil {
		return nil, err
	}

	files := []gitmodel.FileStat{}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) != 3 {
			continue
		}
		stat := gitmodel.FileStat{Path: fields[2]}
		if fields[0] == "-" && fields[1] == "-" {
			stat.Binary = true
		} else {
			stat.Added, _ = strconv.Atoi(fields[0])
			stat.Deleted, _ = strconv.Atoi(fields[1])
		}
		files = append(files, stat)
	}

	return &gitmodel.CommitDetail{Commit: commits[0], Files: files}, nil
}
