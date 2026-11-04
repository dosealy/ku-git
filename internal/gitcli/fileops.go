package gitcli

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"kugit/internal/i18n"
)

// ResolveConflictOurs 结束一个文件的合并冲突：取"我方"（当前分支,
// --ours）版本并加入暂存区。等价于手工
// `git checkout --ours <path> && git add <path>`。
func (r *Runner) ResolveConflictOurs(ctx context.Context, dir, path string) error {
	return r.resolveConflict(ctx, dir, path, "--ours")
}

// ResolveConflictTheirs 同上，但取"对方"（被合并分支，--theirs）版本。
func (r *Runner) ResolveConflictTheirs(ctx context.Context, dir, path string) error {
	return r.resolveConflict(ctx, dir, path, "--theirs")
}

func (r *Runner) resolveConflict(ctx context.Context, dir, path, side string) error {
	// checkout --ours/--theirs 只改工作区文件；必须再 add 才算"已解决"
	// （index 里的冲突状态被普通条目覆盖）。
	if _, err := r.RunAsUser(ctx, dir, "checkout", side, "--", path); err != nil {
		return i18n.Newf("git.fileops.checkout_failed", err, "")
	}
	_, err := r.RunAsUser(ctx, dir, "add", "--", path)
	return err
}

// repoRoot 返回 dir 所在仓库的工作树根（`git rev-parse --show-toplevel`），
// 用于把仓库相对路径安全地落成磁盘路径。
func (r *Runner) repoRoot(ctx context.Context, dir string) (string, error) {
	res, err := r.Run(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	root := strings.TrimSpace(string(res.Stdout))
	if root == "" {
		return "", i18n.New("git.fileops.repo_root_missing")
	}
	return root, nil
}

// safeRepoPath 把仓库相对路径（git status 输出的正斜杠形式）拼接到
// 工作树根下。path 来自前端（用户可见的文件名），必须当不可信输入：
// 绝对路径、~ 展开、任何 `..` / `.` 路径元素（两种斜杠都算）一律
// 拒绝——git status 不会产出这些形态，出现即说明是注入。
func safeRepoPath(root, rel string) (string, error) {
	if rel == "" {
		return "", i18n.New("git.fileops.path_empty")
	}
	if strings.ContainsRune(rel, 0) {
		return "", i18n.New("git.fileops.path_invalid")
	}
	if strings.HasPrefix(rel, "~") {
		return "", i18n.Newf("git.fileops.path_home_not_supported", errors.New(rel), "")
	}
	for _, elem := range strings.FieldsFunc(rel, func(r rune) bool { return r == '/' || r == '\\' }) {
		if elem == ".." || elem == "." {
			return "", i18n.Newf("git.fileops.path_escape", errors.New(rel), "")
		}
	}
	native := filepath.Clean("/" + filepath.FromSlash(rel))
	native = strings.TrimPrefix(strings.TrimPrefix(native, "/"), `\`)
	if native == "" || native == "." || filepath.IsAbs(native) || strings.HasPrefix(native, "..") {
		return "", i18n.Newf("git.fileops.path_escape", errors.New(rel), "")
	}
	return filepath.Join(root, native), nil
}

// ReadConflictFile 返回冲突文件的工作区内容（含 <<<<<<< / ||||||| /
// ======= / >>>>>>> 标记），供内置冲突解决器解析展示。只接受 UTF-8
// 纯文本：其他编码经过 Wails 的 string 往返会被替换字符污染，写回即
// 损坏文件——这类内容直接报错，引导用户改用外部合并工具。
func (r *Runner) ReadConflictFile(ctx context.Context, dir, path string) (string, error) {
	root, err := r.repoRoot(ctx, dir)
	if err != nil {
		return "", err
	}
	full, err := safeRepoPath(root, path)
	if err != nil {
		return "", err
	}
	// 符号链接冲突：读到的会是链接目标的内容（可能在仓库外），拒绝。
	if st, err := os.Lstat(full); err == nil && st.Mode()&os.ModeSymlink != 0 {
		return "", i18n.Newf("git.fileops.symlink_conflict", errors.New(path), "")
	}
	data, err := os.ReadFile(full)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(data) {
		return "", i18n.Newf("git.fileops.not_utf8", errors.New(path), "")
	}
	if bytes.IndexByte(data, 0) >= 0 {
		return "", i18n.Newf("git.fileops.binary_file", errors.New(path), "")
	}
	return string(data), nil
}

// ReadWorkingFile returns path's current working-tree content
// (repo-relative, forward slashes) as UTF-8 text, backing the "查看文件内容"
// dialog. It needs no commit history, so it works for brand-new files that
// `git blame` and `git log` cannot help with. Path validation, symlink
// rejection and the UTF-8-only rule are shared with ReadConflictFile; only
// the error messages differ, since a viewer should not point users at merge
// tools.
func (r *Runner) ReadWorkingFile(ctx context.Context, dir, path string) (string, error) {
	content, err := r.ReadConflictFile(ctx, dir, path)
	if err == nil {
		return content, nil
	}
	if c := i18n.AsCoded(err); c != nil {
		switch c.Code {
		case "git.fileops.symlink_conflict":
			return "", i18n.Newf("git.fileops.view_symlink", errors.New(path), "")
		case "git.fileops.not_utf8":
			return "", i18n.Newf("git.fileops.view_not_utf8", errors.New(path), "")
		case "git.fileops.binary_file":
			return "", i18n.Newf("git.fileops.view_binary", errors.New(path), "")
		}
	}
	if errors.Is(err, fs.ErrNotExist) {
		return "", i18n.Newf("git.fileops.view_missing", errors.New(path), "")
	}
	return "", err
}

// ResolveConflictContent 把解决后的内容写回工作区文件并 `git add`，
// 标记该文件冲突已解决——ResolveConflictOurs/Theirs 的通用版本，内容
// 由用户在前端逐块选择或手工编辑而来。写回沿用文件现有权限位。
func (r *Runner) ResolveConflictContent(ctx context.Context, dir, path, content string) error {
	root, err := r.repoRoot(ctx, dir)
	if err != nil {
		return err
	}
	full, err := safeRepoPath(root, path)
	if err != nil {
		return err
	}
	mode := os.FileMode(0o644)
	if st, err := os.Lstat(full); err == nil {
		// 符号链接上 WriteFile 会穿透链接写到仓库外，必须拒绝。
		if st.Mode()&os.ModeSymlink != 0 {
			return i18n.Newf("git.fileops.symlink_conflict", errors.New(path), "")
		}
		mode = st.Mode().Perm()
	}
	if err := os.WriteFile(full, []byte(content), mode); err != nil {
		return err
	}
	// path 是仓库相对路径，add 必须相对仓库根执行。
	if _, err := r.RunAsUser(ctx, root, "add", "--", path); err != nil {
		return i18n.Newf("git.fileops.add_failed", err, "")
	}
	return nil
}

// FileHistory 是"文件历史"面板的一行：提交元数据 + 该提交对此文件
// 的增删行数，来自 `git log --follow --numstat -- <path>`。
type FileHistoryEntry struct {
	SHA       string `json:"sha"`
	Author    string `json:"author"`
	Date      string `json:"date"`
	Subject   string `json:"subject"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

// FileHistory walks the history of one file (following renames), newest
// first, with per-commit line counts. The single `git log --follow
// --numstat -- <path>` output interleaves commit records and numstat
// lines; parseFileHistory pairs them up.
func (r *Runner) FileHistory(ctx context.Context, dir, path string) ([]FileHistoryEntry, error) {
	res, err := r.Run(ctx, dir,
		"log", "--follow", "--date=iso-strict",
		"--format=%H"+unitSep+"%an"+unitSep+"%ad"+unitSep+"%s",
		"--numstat", "--", path)
	if err != nil {
		return nil, err
	}
	return parseFileHistory(string(res.Stdout)), nil
}

func parseFileHistory(out string) []FileHistoryEntry {
	entries := []FileHistoryEntry{}
	var cur *FileHistoryEntry
	for _, line := range strings.Split(out, "\n") {
		if line == "" {
			continue
		}
		if fields := strings.Split(line, unitSep); len(fields) == 4 {
			entries = append(entries, FileHistoryEntry{
				SHA:     fields[0],
				Author:  fields[1],
				Date:    fields[2],
				Subject: fields[3],
			})
			cur = &entries[len(entries)-1]
			continue
		}
		// numstat line: "<add>\t<del>\t<path>"
		if cur != nil {
			if nf := strings.Split(line, "\t"); len(nf) >= 2 {
				cur.Additions = atoiSafe(nf[0])
				cur.Deletions = atoiSafe(nf[1])
				cur = nil // 每个提交只跟一行 numstat（--follow 单文件）
			}
		}
	}
	return entries
}

func atoiSafe(s string) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			return n
		}
		n = n*10 + int(c-'0')
	}
	return n
}

// BlameLine is one line of `git blame` output: which commit last touched
// it, who, when — rendered as an annotation gutter in the file view.
type BlameLine struct {
	SHA     string `json:"sha"`
	Author  string `json:"author"`
	Date    string `json:"date"`
	LineNo  int    `json:"lineNo"`
	Content string `json:"content"`
}

// Blame annotates every line of path at HEAD with the commit that last
// changed it, using the compact "sha (author date lineno) content"
// format of `git blame --date=iso-strict`.
func (r *Runner) Blame(ctx context.Context, dir, path string) ([]BlameLine, error) {
	res, err := r.Run(ctx, dir, "blame", "--date=iso-strict", "--", path)
	if err != nil {
		// A file that is untracked or only staged is not in HEAD yet.
		var gitErr *GitError
		if errors.As(err, &gitErr) && strings.Contains(gitErr.Stderr, "no such path") {
			return nil, i18n.New("git.blame.not_committed")
		}
		return nil, err
	}
	lines := []BlameLine{}
	for _, line := range strings.Split(strings.TrimRight(string(res.Stdout), "\n"), "\n") {
		if line == "" {
			continue
		}
		// "^sha... (Author YYYY-MM-DD hh:mm ±zzz lineno) content"
		sha := strings.TrimLeft(line[:min(40, len(line))], "^ ")
		if i := strings.Index(line, "("); i > 0 && strings.Contains(line, ")") {
			rest := line[i+1:]
			if j := strings.Index(rest, ")"); j >= 0 {
				meta := strings.Fields(rest[:j])
				content := rest[j+1:]
				if len(content) > 0 && content[0] == ' ' {
					content = content[1:]
				}
				bl := BlameLine{SHA: sha, Content: content}
				// meta: [作者(可含空格)..., 日期(单个 iso token), 行号]
				if len(meta) >= 3 {
					if n := atoiSafe(meta[len(meta)-1]); n > 0 {
						bl.LineNo = n
						bl.Date = meta[len(meta)-2]
						bl.Author = strings.Join(meta[:len(meta)-2], " ")
					}
				}
				lines = append(lines, bl)
			}
		}
	}
	return lines, nil
}

// ReflogEntry is one row of `git reflog` on HEAD — the "undo" source.
type ReflogEntry struct {
	Selector string `json:"selector"` // e.g. "HEAD@{1}"
	SHA      string `json:"sha"`
	Action   string `json:"action"` // e.g. "commit: ..." / "reset: moving to ..."
}

// ListReflog returns recent HEAD reflog entries, newest first.
func (r *Runner) ListReflog(ctx context.Context, dir string) ([]ReflogEntry, error) {
	res, err := r.Run(ctx, dir, "reflog", "--format=%gd%x09%H%x09%gs")
	if err != nil {
		return nil, err
	}
	entries := []ReflogEntry{}
	for _, line := range strings.Split(strings.TrimRight(string(res.Stdout), "\n"), "\n") {
		if line == "" {
			continue
		}
		f := strings.SplitN(line, "\t", 3)
		if len(f) != 3 {
			continue
		}
		entries = append(entries, ReflogEntry{Selector: f[0], SHA: f[1], Action: f[2]})
	}
	return entries, nil
}

// UndoLastOperation resets HEAD to where it was before the most recent
// HEAD-moving operation: `git reset --hard HEAD@{1}`. Destructive — the
// frontend confirms with the user and shows the entry being restored.
func (r *Runner) UndoLastOperation(ctx context.Context, dir string) (target ReflogEntry, err error) {
	entries, err := r.ListReflog(ctx, dir)
	if err != nil {
		return target, err
	}
	if len(entries) < 2 {
		return target, i18n.New("git.fileops.nothing_to_undo")
	}
	target = entries[1]
	_, err = r.RunAsUser(ctx, dir, "reset", "--hard", target.Selector)
	return target, err
}
