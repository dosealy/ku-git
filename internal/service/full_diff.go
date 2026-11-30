package service

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"kugit/internal/i18n"
)

type DiffTexts struct {
	Original string `json:"original"`
	Modified string `json:"modified"`
}

func (s *RepoService) commitPatch(repo, sha, path, contextArg string) ([]byte, error) {
	if (len(sha) != 40 && len(sha) != 64) || strings.Trim(sha, "0123456789abcdefABCDEF") != "" {
		return nil, errors.New("invalid commit ID")
	}
	res, err := s.runner.Run(context.Background(), repo, "--literal-pathspecs", "show", "--format=", "--root", "--diff-merges=first-parent", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", contextArg, sha, "--", path)
	if err != nil {
		return nil, err
	}
	return res.Stdout, nil
}

// FullDiffTexts reads both sides from one full-context patch so that Git's
// filters, index and revision selection match the compact preview.
func (s *RepoService) FullDiffTexts(repo, path, mode, a, b string) (DiffTexts, error) {
	const full = "-U2147483647"
	var raw []byte
	var err error
	if path == "" {
		return DiffTexts{}, errors.New("missing path")
	}
	switch mode {
	case "worktree", "index":
		raw, err = s.workingPatch(repo, path, mode == "index", full)
	case "commit":
		raw, err = s.commitPatch(repo, b, path, full)
	case "new":
		body, err := s.ReadWorkingFile(repo, path)
		if len(body) > 8<<20 {
			return DiffTexts{}, i18n.New("split.large")
		}
		return DiffTexts{Modified: body}, err
	default:
		raw, err = s.review(repo, a, b, mode, []string{"--no-color", "--no-ext-diff", "--no-textconv", "-p", full}, path)
	}
	if err != nil {
		return DiffTexts{}, err
	}
	if len(raw) > 8<<20 {
		return DiffTexts{}, i18n.New("split.large")
	}
	var left, right bytes.Buffer
	inHunk := false
	var last byte
	for len(raw) > 0 {
		line, rest, _ := bytes.Cut(raw, []byte{'\n'})
		raw = rest
		if bytes.HasPrefix(line, []byte("@@ ")) {
			inHunk = true
			continue
		}
		if !inHunk || len(line) == 0 {
			continue
		}
		if line[0] == '\\' {
			if last != '+' && left.Len() > 0 {
				left.Truncate(left.Len() - 1)
			}
			if last != '-' && right.Len() > 0 {
				right.Truncate(right.Len() - 1)
			}
			continue
		}
		if line[0] != ' ' && line[0] != '+' && line[0] != '-' {
			return DiffTexts{}, i18n.New("diff.stale")
		}
		if !utf8.Valid(line) || bytes.IndexByte(line, 0) >= 0 {
			return DiffTexts{}, i18n.New("split.encoding")
		}
		last = line[0]
		if last != '+' {
			left.Write(line[1:])
			left.WriteByte('\n')
		}
		if last != '-' {
			right.Write(line[1:])
			right.WriteByte('\n')
		}
	}
	if !inHunk {
		return DiffTexts{}, i18n.New("split.noText")
	}
	return DiffTexts{Original: left.String(), Modified: right.String()}, nil
}
