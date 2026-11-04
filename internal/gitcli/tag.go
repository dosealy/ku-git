package gitcli

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"kugit/internal/i18n"
)

// Tag is one entry from `git for-each-ref refs/tags`. Annotated tags
// (tagType "tag") are real git objects and carry a Tagger; lightweight tags
// (tagType "commit") are just named refs to a commit and have no Tagger.
type Tag struct {
	Name   string `json:"name"`
	SHA    string `json:"sha"`
	Type   string `json:"type"` // "tag" (annotated) or "commit" (lightweight)
	Tagger string `json:"tagger,omitempty"`
	Date   string `json:"date,omitempty"` // 创建时间（iso-strict），仅用于排序
}

// ListTags lists all tags in the repo (lightweight + annotated), in
// for-each-ref's natural ordering (alphabetical by tag name).
func (r *Runner) ListTags(ctx context.Context, dir string) ([]Tag, error) {
	res, err := r.Run(ctx, dir, "for-each-ref", "--format=%(refname:short)\t%(objectname)\t%(*objectname)\t%(objecttype)\t%(tagger)\t%(creatordate:iso-strict)", "refs/tags")
	if err != nil {
		return nil, err
	}
	tags := []Tag{}
	for _, line := range strings.Split(string(res.Stdout), "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 6)
		if len(fields) < 4 {
			continue
		}
		tag := Tag{
			Name: fields[0],
			SHA:  fields[2], // dereferenced SHA for annotated tags
			Type: fields[3],
		}
		if tag.SHA == "" {
			tag.SHA = fields[1] // lightweight: point at the commit directly
		}
		if len(fields) >= 5 {
			tag.Tagger = fields[4]
		}
		if len(fields) >= 6 {
			tag.Date = fields[5]
		}
		tags = append(tags, tag)
	}
	return tags, nil
}

// CreateTag creates a tag at target. If message is non-empty, the tag is
// created annotated (`git tag -a -m <message> <name> <target>`); otherwise
// it's a lightweight tag (`git tag <name> <target>`).
func (r *Runner) CreateTag(ctx context.Context, dir, name, target, message string) error {
	if err := validateRefArg("tag name", name); err != nil {
		return err
	}
	if err := validateOptionalRefArg("target commit", target); err != nil {
		return err
	}
	if strings.ContainsAny(message, "\x00") {
		return i18n.New("git.tag.message_invalid_chars")
	}
	if target == "" {
		target = "HEAD"
	}
	if message != "" {
		_, err := r.RunAsUser(ctx, dir, "tag", "-a", "-m", message, "--", name, target)
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "tag", "--", name, target)
	return err
}

// DeleteTag removes a local tag (`git tag -d <name>`).
func (r *Runner) DeleteTag(ctx context.Context, dir, name string) error {
	if err := validateRefArg("tag name", name); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "tag", "-d", "--", name)
	return err
}

// PushTag pushes a single tag to the given remote (`git push <remote> <tag>`).
// To push all tags at once, callers can iterate or use PushAllTags.
func (r *Runner) PushTag(ctx context.Context, dir, remote, name string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("tag name", name); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--", remote, "refs/tags/"+name)
	return err
}

// DeleteRemoteTag deletes the tag on the remote server itself
// (`git push <remote> --delete refs/tags/<name>`). The fully qualified ref
// keeps the refspec inside the tags namespace even if a branch shares the name.
// The local tag is left alone; callers delete it separately if wanted.
func (r *Runner) DeleteRemoteTag(ctx context.Context, dir, remote, name string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	if err := validateRefArg("tag name", name); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--progress", "--delete", "--", remote, "refs/tags/"+name)
	return err
}

// clobberRejectRe matches the per-tag line git prints when a fetched tag has
// the same name as a local tag but points to a different object:
//
//	! [rejected]        v1.0 -> v1.0  (would clobber existing tag)
var clobberRejectRe = regexp.MustCompile(`\[rejected\]\s+(\S+)\s+->\s+\S+\s+\(would clobber existing tag\)`)

// FetchTags downloads every tag from all remotes (`git fetch --all --tags`).
// A plain fetch only auto-follows tags that point into the history it brings
// in, so tags on other commits (or created on the server afterwards) are
// missed. There is no --prune-tags, so local-only tags are never removed.
//
// Without force, a tag that exists locally but points to a different object
// on the remote is not overwritten: git still downloads every other tag, exits
// non-zero, and the conflicting tag names are returned in rejected (err is
// nil when those rejections are the only failure). With force the remote
// version replaces the local tag.
func (r *Runner) FetchTags(ctx context.Context, dir string, force bool, onLine func(string)) (rejected []string, err error) {
	args := []string{"fetch", "--all", "--tags", "--progress"}
	if force {
		args = append(args, "--force")
	}
	_, err = r.RunAsUserWithProgress(ctx, dir, onLine, args...)
	rejected = []string{}
	if err == nil {
		return rejected, nil
	}
	var gitErr *GitError
	if !errors.As(err, &gitErr) {
		return rejected, err
	}
	seen := map[string]struct{}{}
	for _, m := range clobberRejectRe.FindAllStringSubmatch(gitErr.Stderr, -1) {
		if _, dup := seen[m[1]]; dup {
			continue
		}
		seen[m[1]] = struct{}{}
		rejected = append(rejected, m[1])
	}
	if len(rejected) > 0 {
		return rejected, nil
	}
	return rejected, err
}

// PushAllTags pushes every local tag to the given remote (`git push <remote> --tags`).
func (r *Runner) PushAllTags(ctx context.Context, dir, remote string, onLine func(string)) error {
	if err := validateRefArg("remote name", remote); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--tags", "--", remote)
	return err
}
