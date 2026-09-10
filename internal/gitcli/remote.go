package gitcli

import (
	"context"
	"strings"
)

// Remote is one entry from `git remote -v`.
type Remote struct {
	Name     string `json:"name"`
	FetchURL string `json:"fetchUrl"`
	PushURL  string `json:"pushUrl"`
}

// ListRemotes lists configured remotes with their fetch/push URLs.
func (r *Runner) ListRemotes(ctx context.Context, dir string) ([]Remote, error) {
	res, err := r.Run(ctx, dir, "remote", "-v")
	if err != nil {
		return nil, err
	}

	byName := map[string]*Remote{}
	var order []string
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		// "origin\thttps://example.com/repo.git (fetch)"
		fields := strings.SplitN(line, "\t", 2)
		if len(fields) != 2 {
			continue
		}
		name := fields[0]
		rest := strings.TrimSpace(fields[1])
		isPush := strings.HasSuffix(rest, "(push)")
		url := strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(rest, "(push)"), "(fetch)"))

		rm, ok := byName[name]
		if !ok {
			rm = &Remote{Name: name}
			byName[name] = rm
			order = append(order, name)
		}
		if isPush {
			rm.PushURL = url
		} else {
			rm.FetchURL = url
		}
	}

	remotes := make([]Remote, 0, len(order))
	for _, name := range order {
		remotes = append(remotes, *byName[name])
	}
	return remotes, nil
}

// AddRemote adds a new remote (`git remote add <name> <url>`).
func (r *Runner) AddRemote(ctx context.Context, dir, name, url string) error {
	if err := validateRefArg("remote name", name); err != nil {
		return err
	}
	if err := validateRemoteURL(url); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "remote", "add", "--", name, url)
	return err
}

// RemoveRemote removes a remote (`git remote remove <name>`).
func (r *Runner) RemoveRemote(ctx context.Context, dir, name string) error {
	if err := validateRefArg("remote name", name); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "remote", "remove", "--", name)
	return err
}
