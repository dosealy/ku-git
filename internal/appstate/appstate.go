// Package appstate persists small pieces of app state (repo registry,
// groups, settings) as JSON under the OS user config directory.
package appstate

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"

	"github.com/google/uuid"
)

// Group is a user-defined folder for organizing repos in the repo list.
type Group struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Repo is one registered repository entry in the repo list.
type Repo struct {
	Path    string `json:"path"` // absolute path, doubles as a stable identifier
	Name    string `json:"name"`
	GroupID string `json:"groupId,omitempty"`
}

// State is the full persisted app state.
type State struct {
	Groups []Group `json:"groups"`
	Repos  []Repo  `json:"repos"`
}

func configPath() (string, error) {
	dir := os.Getenv("FASTGIT_CONFIG_DIR")
	if dir == "" {
		var err error
		dir, err = os.UserConfigDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(dir, "fast-git")
	}
	appDir := dir
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		return "", err
	}
	return filepath.Join(appDir, "state.json"), nil
}

// Load reads persisted state, returning a zero-value State if none exists yet.
func Load() (*State, error) {
	path, err := configPath()
	if err != nil {
		return &State{}, err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return &State{}, nil
	}
	if err != nil {
		return &State{}, err
	}
	var s State
	if err := json.Unmarshal(data, &s); err != nil {
		return &State{}, err
	}
	return &s, nil
}

// Save writes state to disk.
func (s *State) Save() error {
	path, err := configPath()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

// AddRepo registers path in the repo list (idempotent: re-adding an
// already-registered path just updates its name/group).
func (s *State) AddRepo(path, name, groupID string) Repo {
	for i, r := range s.Repos {
		if r.Path == path {
			s.Repos[i].Name = name
			if groupID != "" {
				s.Repos[i].GroupID = groupID
			}
			return s.Repos[i]
		}
	}
	repo := Repo{Path: path, Name: name, GroupID: groupID}
	s.Repos = append(s.Repos, repo)
	return repo
}

// RemoveRepo unregisters a repo by path (does not touch the filesystem).
func (s *State) RemoveRepo(path string) {
	filtered := s.Repos[:0]
	for _, r := range s.Repos {
		if r.Path != path {
			filtered = append(filtered, r)
		}
	}
	s.Repos = filtered
}

// MoveRepoToGroup reassigns a repo's group (empty groupID = ungrouped).
func (s *State) MoveRepoToGroup(path, groupID string) bool {
	for i, r := range s.Repos {
		if r.Path == path {
			s.Repos[i].GroupID = groupID
			return true
		}
	}
	return false
}

// AddGroup creates a new group and returns it.
func (s *State) AddGroup(name string) Group {
	group := Group{ID: uuid.NewString(), Name: name}
	s.Groups = append(s.Groups, group)
	return group
}

// RenameGroup updates a group's display name.
func (s *State) RenameGroup(id, name string) bool {
	for i, g := range s.Groups {
		if g.ID == id {
			s.Groups[i].Name = name
			return true
		}
	}
	return false
}

// DeleteGroup removes a group; repos in it become ungrouped.
func (s *State) DeleteGroup(id string) {
	filtered := s.Groups[:0]
	for _, g := range s.Groups {
		if g.ID != id {
			filtered = append(filtered, g)
		}
	}
	s.Groups = filtered
	for i, r := range s.Repos {
		if r.GroupID == id {
			s.Repos[i].GroupID = ""
		}
	}
}
