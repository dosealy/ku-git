package gitcli

import (
	"context"
	"fmt"
	"strings"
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
	if err := validateRefArg("标签名", name); err != nil {
		return err
	}
	if err := validateOptionalRefArg("目标提交", target); err != nil {
		return err
	}
	if strings.ContainsAny(message, "\x00") {
		return fmt.Errorf("标签说明包含非法字符")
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
	if err := validateRefArg("标签名", name); err != nil {
		return err
	}
	_, err := r.RunAsUser(ctx, dir, "tag", "-d", "--", name)
	return err
}

// PushTag pushes a single tag to the given remote (`git push <remote> <tag>`).
// To push all tags at once, callers can iterate or use PushAllTags.
func (r *Runner) PushTag(ctx context.Context, dir, remote, name string, onLine func(string)) error {
	if err := validateRefArg("远程名", remote); err != nil {
		return err
	}
	if err := validateRefArg("标签名", name); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--", remote, "refs/tags/"+name)
	return err
}

// PushAllTags pushes every local tag to the given remote (`git push <remote> --tags`).
func (r *Runner) PushAllTags(ctx context.Context, dir, remote string, onLine func(string)) error {
	if err := validateRefArg("远程名", remote); err != nil {
		return err
	}
	_, err := r.RunAsUserWithProgress(ctx, dir, onLine, "push", "--tags", "--", remote)
	return err
}
