package gitcli

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// TreeEntry is one node of the repository browser tree in the repo panel:
// either a plain directory (browsable, clickable to filter the change list)
// or a submodule (declared in .gitmodules; may not exist on disk yet).
type TreeEntry struct {
	Name        string `json:"name"`
	Path        string `json:"path"` // repo-relative, forward slashes
	IsSubmodule bool   `json:"isSubmodule"`
	// SubmoduleState is set only for submodules declared in .gitmodules
	// ("ok", "uninit", "modified", "conflict"); "" = plain directory or
	// an undeclared nested repository.
	SubmoduleState string `json:"submoduleState"`
}

// ListSubmodules returns every submodule declared in .gitmodules, from
// `git submodule status` (non-recursive: paths are relative to the
// superproject root). Uninitialized submodules are included - git prefixes
// their line with "-" - which is exactly the case the tree must surface,
// since they have no directory on disk for ReadDir to discover.
func (r *Runner) ListSubmodules(ctx context.Context, dir string) ([]TreeEntry, error) {
	res, err := r.Run(ctx, dir, "submodule", "status")
	if err != nil {
		return nil, err
	}
	var entries []TreeEntry
	for _, line := range strings.Split(strings.TrimSpace(string(res.Stdout)), "\n") {
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		subPath := filepath.ToSlash(fields[1])
		entries = append(entries, TreeEntry{
			Name:           path.Base(subPath),
			Path:           subPath,
			IsSubmodule:    true,
			SubmoduleState: submoduleState(fields[0]),
		})
	}
	return entries, nil
}

// submoduleState maps the one-char status prefix of a `git submodule
// status` line ("-", "+", "U", " ") to the frontend-facing token.
func submoduleState(shaField string) string {
	switch {
	case strings.HasPrefix(shaField, "-"):
		return "uninit"
	case strings.HasPrefix(shaField, "+"):
		return "modified"
	case strings.HasPrefix(shaField, "U"):
		return "conflict"
	default:
		return "ok"
	}
}

// ListTreeEntries lists the directories and submodules directly below
// relPath (repo-relative, forward slashes; "" is the repo root), one level
// per call - the frontend tree loads children lazily on expand, so listing
// a huge monorepo stays O(entries of one folder).
//
// The result merges two sources:
//  1. os.ReadDir - plain directories on disk. A directory containing a
//     ".git" marker is a nested repository that isn't declared as a
//     submodule (someone cloned inside the worktree); it is kept and
//     flagged so the UI can render it like a submodule.
//  2. `git submodule status` - declared submodules. An initialized one
//     already has a directory on disk (deduped against source 1); an
//     uninitialized one exists only here and must be merged in, otherwise
//     it would be invisible in the tree.
func (r *Runner) ListTreeEntries(ctx context.Context, dir string, relPath string) ([]TreeEntry, error) {
	if relPath != "" {
		clean := filepath.Clean(filepath.FromSlash(relPath))
		if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
			return nil, fmt.Errorf("invalid tree path %q", relPath)
		}
	}

	subs, _ := r.ListSubmodules(ctx, dir) // best effort: not every repo has submodules
	subByPath := make(map[string]TreeEntry, len(subs))
	for _, s := range subs {
		subByPath[s.Path] = s
	}

	abs := dir
	if relPath != "" {
		abs = filepath.Join(dir, filepath.FromSlash(relPath))
	}
	files, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}

	entries := make([]TreeEntry, 0, len(files)+len(subs))
	seen := make(map[string]bool, len(files))
	for _, f := range files {
		name := f.Name()
		if name == ".git" {
			continue
		}
		if !f.IsDir() {
			continue // the tree only browses folders; files stay in the change list
		}
		rel := name
		if relPath != "" {
			rel = relPath + "/" + name
		}
		seen[rel] = true
		nestedRepo := false
		if _, err := os.Stat(filepath.Join(abs, name, ".git")); err == nil {
			nestedRepo = true
		}
		if sub, ok := subByPath[rel]; ok {
			entries = append(entries, sub)
		} else {
			entries = append(entries, TreeEntry{
				Name:        name,
				Path:        rel,
				IsSubmodule: nestedRepo,
			})
		}
	}

	// Uninitialized submodules never showed up in ReadDir: add them here so
	// they remain discoverable. Only those whose parent is exactly relPath
	// (submodule status paths are always superproject-root-relative).
	for _, s := range subs {
		if seen[s.Path] {
			continue
		}
		parent := path.Dir(s.Path)
		if parent == "." {
			parent = ""
		}
		if parent == relPath {
			entries = append(entries, s)
		}
	}

	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	return entries, nil
}

// DirFileEntry is one regular file directly inside a browsed directory,
// for the file-browser panel. Sibling of TreeEntry, which is folders and
// submodules only (the repo-tree navigator deliberately excludes files).
type DirFileEntry struct {
	Name string `json:"name"`
	Path string `json:"path"` // repo-relative, forward slashes
}

// ListDirFiles lists the regular files directly inside relPath
// (repo-relative, forward slashes; "" is the repo root), one level per
// call - same lazy, one-folder-at-a-time contract as ListTreeEntries.
func (r *Runner) ListDirFiles(ctx context.Context, dir string, relPath string) ([]DirFileEntry, error) {
	if relPath != "" {
		clean := filepath.Clean(filepath.FromSlash(relPath))
		if clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
			return nil, fmt.Errorf("invalid tree path %q", relPath)
		}
	}

	abs := dir
	if relPath != "" {
		abs = filepath.Join(dir, filepath.FromSlash(relPath))
	}
	files, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}

	entries := make([]DirFileEntry, 0, len(files))
	for _, f := range files {
		if f.IsDir() {
			continue
		}
		name := f.Name()
		rel := name
		if relPath != "" {
			rel = relPath + "/" + name
		}
		entries = append(entries, DirFileEntry{Name: name, Path: rel})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	return entries, nil
}
