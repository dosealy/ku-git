// Git-side error translations. These keys mirror the Go-side catalog
// in internal/i18n/i18n.go (service.*) and internal/gitcli/errors.go
// (git.error.*). When the Wails bridge hands us an error, its message
// carries the key: a *CodedError's Error() IS the code, while a
// *GitError's Error() embeds `key=<code>` mid-message. formatError.ts
// extracts the key and looks it up here.
//
// The maps are flat (dotted keys) and are merged into the default
// "translation" namespace in i18n/index.ts — i18next resolves flat
// dotted keys natively (ignoreJSONStructure defaults to true), so no
// namespace prefix is needed at call sites.
//
// Placeholders use i18next's {{double-brace}} syntax (NOT the Go
// catalog's single-brace {name} syntax — each engine substitutes with
// its own). stderr values are git's raw stderr output and are
// interpolated verbatim, never translated or rewritten.

export const gitErrorZh = {
  "service.clone.busy": "已有克隆任务在进行中，请等待完成或先取消再开始新任务。",
  "service.commit.empty": "没有已暂存的变更，无法提交。请先暂存至少一个文件。",
  "service.commit.message_empty": "提交信息不能为空，请填写后重试。",
  "service.repo.not_open": "尚未打开任何仓库，请先打开或克隆一个。",
  "service.repo.already_open": "已有一个打开的仓库，请先关闭再打开新的。",
  "service.repo.invalid": "所选路径不是一个有效的 Git 仓库。",
  "service.license.invalid": "授权文件无效或已被篡改。",
  "service.license.expired": "授权已过期，请续费后继续使用 fast-git。",
  "service.push.no_upstream": "当前分支没有上游，请先用 `git push -u <remote> <branch>` 设置。",
  "service.pull.uncommitted": "当前有未提交的变更会被覆盖，请先提交或暂存。",
  "service.stash.created": "已暂存 {{count}} 个文件。",
  "service.stash.applied": "已应用 stash@{{index}}：{{name}}。",
  "service.stash.empty": "暂存列表为空，没有可应用的内容。",
  "service.worktree.exists": "该路径下已存在 worktree，请删除或选择其他分支。",
  "service.credential.cancelled": "已取消身份验证。",
  "service.update.check_failed": "无法连接更新服务器，请检查网络后重试。",

  "git.error.generic": "Git 操作失败：{{stderr}}",
  "git.error.not_a_repo": "所选路径不是一个 Git 仓库。",
  "git.error.auth_failed": "身份验证失败，请检查用户名/密码或 SSH 密钥。",
  "git.error.network": "无法连接远程服务器，请检查网络。",
  "git.error.non_fast_forward": "当前分支落后于 {{remoteRef}}，请先拉取。",
  "git.error.merge_conflict": "合并冲突{{files}}，请先解决冲突后重试。",
  "git.error.checkout_conflict": "本地修改会被覆盖（{{file}}），请先提交或暂存。",
  "git.error.branch_not_merged": "分支未合并，仍要继续吗？"
}

export const gitErrorEn = {
  "service.clone.busy": "A clone is already running. Wait for it to finish or cancel it before starting a new one.",
  "service.commit.empty": "No changes are staged for commit. Stage at least one file first.",
  "service.commit.message_empty": "Commit message is empty. Type a message and try again.",
  "service.repo.not_open": "No repository is open. Open or clone one first.",
  "service.repo.already_open": "A repository is already open. Close it before opening a new one.",
  "service.repo.invalid": "The selected path is not a valid git repository.",
  "service.license.invalid": "The license file is invalid or has been tampered with.",
  "service.license.expired": "Your license has expired. Please renew to continue using fast-git.",
  "service.push.no_upstream": "The current branch has no upstream. Set one with `git push -u <remote> <branch>` first.",
  "service.pull.uncommitted": "Uncommitted changes would be overwritten by the pull. Commit or stash them first.",
  "service.stash.created": "Stashed {{count}} files.",
  "service.stash.applied": "Applied stash@{{index}}: {{name}}.",
  "service.stash.empty": "No stash entries to apply.",
  "service.worktree.exists": "A worktree at that path already exists. Remove it or pick another branch.",
  "service.credential.cancelled": "Authentication was cancelled.",
  "service.update.check_failed": "Could not reach the update server. Check your network and try again later.",

  "git.error.generic": "Git command failed: {{stderr}}",
  "git.error.not_a_repo": "The selected path is not a Git repository.",
  "git.error.auth_failed": "Authentication failed. Check your username/password or SSH key.",
  "git.error.network": "Cannot reach the remote server. Check your network.",
  "git.error.non_fast_forward": "Your branch is behind {{remoteRef}}. Pull first.",
  "git.error.merge_conflict": "Merge conflict{{files}}. Resolve it and try again.",
  "git.error.checkout_conflict": "Local changes would be overwritten ({{file}}). Commit or stash them first.",
  "git.error.branch_not_merged": "Branch is not fully merged."
}
