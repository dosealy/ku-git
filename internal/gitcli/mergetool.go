package gitcli

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync/atomic"
	"time"
)

// mergetoolTimeout 独立于 defaultTimeout：合并工具以 --wait 语义运行，
// git 会一直阻塞到用户在外部 GUI 里解决完并关闭窗口——时长完全由
// 人的编辑速度决定，几分钟到几十分钟都正常。
const mergetoolTimeout = 2 * time.Hour

// OpenMergeTool 为仓库中所有冲突文件启动图形合并工具
// (`git mergetool --no-prompt`) 并等待用户完成：git 内置工具定义都用
// --wait 启动 GUI，所以本调用直到工具窗口关闭才返回，前端可以据此
// 自动刷新状态。返回值是给用户看的结果摘要。
//
// 工具选择，按优先级：
//  1. 用户已配置 merge.tool（repo/global/system 任一层）→ 原样使用，
//     用户自己的 git 配置永远优先；
//  2. 未配置 → 探测本机常见图形合并工具（mergeToolCandidates，专用
//     工具优先于通用编辑器），命中后通过命令行 -c 临时注入
//     merge.tool 与 mergetool.<tool>.path——不写任何配置文件，
//     终端里跑 `git mergetool` 仍走用户自己的配置；
//  3. 都没有 → 返回可操作的指引（装什么 / 怎么配）。
//
// 无 stdin 交互：--no-prompt 抑制启动前的“按回车”；merge.tool 显式
// 设置时 git 不会进入 guess 流程；失败路径的 read 拿到 EOF 直接退出
// （Stdin 为 null 设备），不会挂起。工具退出后若文件未变，git 视为
// 解决失败并返回非零——前端正好以此区分“用户取消”和“完成”。
//
// 另注入 mergetool.keepBackup=false（仅当用户未显式配置该键时）：
// git 默认 true，解决成功后会把冲突前的文件改名为 <file>.orig 留在
// 工作区——在 GUI 应用里这是纯粹的垃圾文件。
func (r *Runner) OpenMergeTool(ctx context.Context, dir string) (string, error) {
	config := []string{}
	summary := ""

	// git config --get 在键未设置时退出码为 1——那是"未配置"，不是错误。
	res, err := r.Run(ctx, dir, "config", "--get", "merge.tool")
	if err == nil {
		if tool := strings.TrimSpace(string(res.Stdout)); tool != "" {
			summary = fmt.Sprintf("已运行 git 配置的合并工具（%s）", tool)
		}
	} else {
		var ge *GitError
		if !errors.As(err, &ge) || ge.ExitCode != 1 {
			return "", err
		}
	}

	if summary == "" {
		label, tool, path, ok := detectMergeTool()
		if !ok {
			return "", fmt.Errorf(
				"未配置 merge.tool，且未在本机找到常见图形合并工具。请任选其一：\n"+
					"1. 安装 VS Code / WinMerge / KDiff3 / TortoiseGit 等工具后重试；\n"+
					"2. 或自行配置：git config --global merge.tool <工具> 与 mergetool.<工具>.path <路径>")
		}
		config = append(config,
			"-c", "merge.tool="+tool,
			"-c", "mergetool."+tool+".path="+path)
		summary = fmt.Sprintf("已用 %s 处理冲突（可在 git 配置 merge.tool 改用其他工具）", label)
	}

	// keepBackup 未配置（退出码 1）时注入 false；用户显式配置过就尊重其选择。
	if _, err := r.Run(ctx, dir, "config", "--get", "mergetool.keepBackup"); err != nil {
		var ge *GitError
		if !errors.As(err, &ge) || ge.ExitCode != 1 {
			return "", err
		}
		config = append(config, "-c", "mergetool.keepBackup=false")
	}

	args := append(config, "mergetool", "--no-prompt")

	atomic.AddInt32(&r.asUserDepth, 1)
	defer atomic.AddInt32(&r.asUserDepth, -1)
	res, err = r.runTimeout(ctx, mergetoolTimeout, dir, nil, args...)
	if err != nil {
		return "", err
	}
	if strings.Contains(string(res.Stdout), "No files need merging") {
		return "没有待解决的冲突", nil
	}
	return summary, nil
}

// mergeToolCandidate 是自动探测的一个候选：tool 是 git 内置工具名
// （git 对其有一整套正确的命令行参数，含 --wait），label 是展示名，
// paths 是按序尝试的安装路径模板（支持 %ProgramFiles% 等环境变量）。
// 列表顺序即优先级：专用合并工具在前，VS Code 这类通用编辑器兜底。
type mergeToolCandidate struct {
	tool  string
	label string
	paths []string
}

var mergeToolCandidates = []mergeToolCandidate{
	{"tortoisemerge", "TortoiseGitMerge", []string{
		`%ProgramFiles%\TortoiseGit\bin\TortoiseGitMerge.exe`,
		`%ProgramFiles(x86)%\TortoiseGit\bin\TortoiseGitMerge.exe`,
		`%ProgramFiles%\TortoiseGit\bin\TortoiseMerge.exe`,
	}},
	{"kdiff3", "KDiff3", []string{
		`%ProgramFiles%\KDiff3\kdiff3.exe`,
		`%ProgramFiles(x86)%\KDiff3\kdiff3.exe`,
		`%LOCALAPPDATA%\Programs\KDiff3\kdiff3.exe`,
	}},
	{"winmerge", "WinMerge", []string{
		`%ProgramFiles%\WinMerge\WinMergeU.exe`,
		`%ProgramFiles(x86)%\WinMerge\WinMergeU.exe`,
		`%LOCALAPPDATA%\Programs\WinMerge\WinMergeU.exe`,
	}},
	{"bc", "Beyond Compare", []string{
		`%ProgramFiles%\Beyond Compare 5\BComp.exe`,
		`%ProgramFiles%\Beyond Compare 4\BComp.exe`,
		`%ProgramFiles(x86)%\Beyond Compare 4\BComp.exe`,
	}},
	{"p4merge", "P4Merge", []string{
		`%ProgramFiles%\Perforce\p4merge.exe`,
		`%ProgramFiles(x86)%\Perforce\p4merge.exe`,
	}},
	{"smerge", "Sublime Merge", []string{
		`%LOCALAPPDATA%\Programs\Sublime Merge\sublime_merge.exe`,
		`%ProgramFiles%\Sublime Merge\sublime_merge.exe`,
	}},
	{"vscode", "VS Code", []string{
		`%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`,
		`%ProgramFiles%\Microsoft VS Code\Code.exe`,
		`%ProgramFiles(x86)%\Microsoft VS Code\Code.exe`,
	}},
}

// MergeToolOption 是配置弹窗里可选的一个外部合并工具。
type MergeToolOption struct {
	Label string `json:"label"` // 展示名，如 "VS Code"
	Tool  string `json:"tool"`  // git 内置工具名，如 "vscode"
	Path  string `json:"path"`  // 探测到的可执行文件路径（正斜杠）
}

// MergeToolInfo 汇总外部合并工具的当前生效配置与本机可用候选。
type MergeToolInfo struct {
	Tool  string            `json:"tool"`  // 当前 merge.tool；空 = 未配置（自动检测）
	Path  string            `json:"path"`  // 当前 mergetool.<tool>.path（Tool 为空时无意义）
	Tools []MergeToolOption `json:"tools"` // 本机探测到的候选，按优先级排序
}

// GetMergeToolConfig 读取外部合并工具的当前生效配置（repo/global/
// system 合并视图）与本机可用候选，供工具菜单的配置弹窗展示。
func (r *Runner) GetMergeToolConfig(ctx context.Context, dir string) (MergeToolInfo, error) {
	info := MergeToolInfo{Tools: detectInstalledMergeTools()}

	// git config --get 在键未设置时退出码为 1——那是"未配置"，不是错误。
	res, err := r.Run(ctx, dir, "config", "--get", "merge.tool")
	if err == nil {
		info.Tool = strings.TrimSpace(string(res.Stdout))
	} else {
		var ge *GitError
		if !errors.As(err, &ge) || ge.ExitCode != 1 {
			return info, err
		}
	}
	if info.Tool == "" {
		return info, nil
	}
	res, err = r.Run(ctx, dir, "config", "--get", "mergetool."+info.Tool+".path")
	if err == nil {
		info.Path = strings.TrimSpace(string(res.Stdout))
	} else {
		var ge *GitError
		if !errors.As(err, &ge) || ge.ExitCode != 1 {
			return info, err
		}
	}
	return info, nil
}

// mergeToolNameRE 校验自定义工具名：它会拼进 mergetool.<name>.path
// 这样的配置键，只放行安全字符集。
var mergeToolNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// SetMergeToolConfig 把外部合并工具选择写入 git 全局配置（--global），
// 命令行里的 git mergetool 也随之生效。tool 为空表示清除配置、回到
// "每次使用时自动检测"；path 为空则不写 mergetool.<tool>.path（适合
// 工具在 PATH 里且工具名是 git 内置定义的场景）。
func (r *Runner) SetMergeToolConfig(ctx context.Context, dir, tool, path string) error {
	tool = strings.TrimSpace(tool)
	path = strings.TrimSpace(path)
	if tool == "" {
		if path != "" {
			return fmt.Errorf("自定义路径需要先填写工具名")
		}
		// --unset 在键本来就不存在时退出码为 5——那正是目标状态。
		if _, err := r.Run(ctx, dir, "config", "--global", "--unset", "merge.tool"); err != nil {
			var ge *GitError
			if !errors.As(err, &ge) || ge.ExitCode != 5 {
				return err
			}
		}
		return nil
	}
	if !mergeToolNameRE.MatchString(tool) {
		return fmt.Errorf("工具名 %q 含不支持的字符（仅限字母、数字与 . _ -）", tool)
	}
	if strings.ContainsAny(path, "\r\n\x00") {
		return fmt.Errorf("工具路径不能包含换行等控制字符")
	}
	if _, err := r.Run(ctx, dir, "config", "--global", "merge.tool", tool); err != nil {
		return err
	}
	if path == "" {
		return nil
	}
	_, err := r.Run(ctx, dir, "config", "--global", "mergetool."+tool+".path", path)
	return err
}

// detectMergeTool 返回本机第一个装了的图形合并工具（候选列表顺序
// 即优先级），未装任何候选时 ok=false。
func detectMergeTool() (label, tool, path string, ok bool) {
	if opts := detectInstalledMergeTools(); len(opts) > 0 {
		return opts[0].Label, opts[0].Tool, opts[0].Path, true
	}
	return "", "", "", false
}

// detectInstalledMergeTools 按候选列表优先级探测本机已安装的全部图形
// 合并工具，供配置弹窗展示可选列表。路径统一转成正斜杠：
// mergetool.<tool>.path 的值会进入 sh 的双引号串，正斜杠免去反斜杠
// 转义的心智负担（Windows 对两种都接受）。
func detectInstalledMergeTools() []MergeToolOption {
	if runtime.GOOS != "windows" {
		return nil
	}
	var found []MergeToolOption
	for _, c := range mergeToolCandidates {
		for _, tmpl := range c.paths {
			p := os.ExpandEnv(tmpl)
			if p != "" && fileExists(p) {
				found = append(found, MergeToolOption{
					Label: c.label,
					Tool:  c.tool,
					Path:  strings.ReplaceAll(p, "\\", "/"),
				})
				break
			}
		}
	}
	return found
}

// mergetoolLeftoverRE 匹配 git-mergetool 临时文件的命名（见
// git-mergetool 中 ${BASE}_BACKUP_$$ 等定义）：`_BACKUP_` / `_BASE_` /
// `_LOCAL_` / `_REMOTE_` / `_LOCAL_LCONFL_` / `_REMOTE_RCONFL_` 后跟
// 进程号，再跟原扩展名。PID 后缀让误伤概率几乎为零——用户自己的
// 文件不会恰好叫 `x_LOCAL_4213.txt`。
var mergetoolLeftoverRE = regexp.MustCompile(
	`_(BACKUP|BASE|LOCAL_LCONFL|REMOTE_RCONFL|LOCAL|REMOTE)_[0-9]+(\.[^./\\]+)?$`)

// CleanMergetoolLeftovers 删除 git-mergetool 散落在工作区的临时文件。
// 它们是未跟踪文件，`git merge --abort` 只重置跟踪文件，会原样留下
// （用户中止合并后最常见的垃圾来源）；mergetool 在"按回车"提示被
// EOF 掐断等提前退出路径上也不会清理。只删文件名严格匹配上述命名
// 模式（含 PID 后缀）的未跟踪文件；单个删除失败忽略不计，返回成功
// 删除的数量。
func (r *Runner) CleanMergetoolLeftovers(ctx context.Context, dir string) (int, error) {
	root, err := r.repoRoot(ctx, dir)
	if err != nil {
		return 0, err
	}
	// 必须在仓库根跑：子目录下 `git ls-files --others` 只列出该子树。
	res, err := r.Run(ctx, root, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return 0, err
	}
	removed := 0
	for _, rel := range strings.Split(string(res.Stdout), "\x00") {
		if rel == "" {
			continue
		}
		native := filepath.FromSlash(rel)
		if !mergetoolLeftoverRE.MatchString(filepath.Base(native)) {
			continue
		}
		if os.Remove(filepath.Join(root, native)) == nil {
			removed++
		}
	}
	return removed, nil
}
