# KuGit

轻量级 Windows Git 桌面客户端。底层直接调用系统里的 `git`，行为与命令行一致，认证、SSH、hooks 和 `.gitconfig` 都沿用现有环境。

官网与下载：https://kugit.sealy.club

## 功能

- 仓库：分组管理、同步状态总览、克隆 / 添加 / 在资源管理器中打开
- 分支与标签：本地 / 远程分支、标签（含获取与删除远程标签）、工作树、贮藏
- 变更：暂存 / 取消暂存 / 丢弃 / 提交、冲突解决、外部合并工具
- 差异：行级与逐词高亮的 Diff
- 历史：提交图谱、全历史搜索（主题 / 正文 / 作者 / SHA / 分支或标签名）、Cherry-pick / Revert / Reset
- 文件：目录浏览、文件历史（左右分栏）、Blame（带搜索）、查看文件内容
- 其他：可停靠的多面板布局、明暗主题、中文 / English、凭据与 SSH 密钥管理、带签名校验的自动更新

目前仅支持 Windows，不包含交互式变基的图形界面和代码托管平台（PR / MR）集成。

## 技术栈

- 后端：Go，[Wails v3](https://v3.wails.io)
- 前端：React + TypeScript + Vite，面板布局使用 flexlayout-react，状态管理使用 zustand
- 发布服务端：`cmd/server`（Go + SQLite），提供版本检查、安装包下载与统计

## 目录结构

```
internal/gitcli     封装 git 命令行的 Runner 及各类操作
internal/service    暴露给前端的 RepoService（Wails 绑定）
internal/updater    自更新：Ed25519 签名 + SHA-256 校验
internal/graph      提交图谱的泳道布局
frontend/src        React 前端
cmd/server          发布服务端
build/              打包脚本与安装程序配置
```

## 构建

依赖：Go、Node.js、[Wails v3 CLI](https://v3.wails.io)、[Task](https://taskfile.dev)，打包安装程序还需要 NSIS。

```bash
# 开发模式（热重载）
wails3 dev

# 生产构建，产物为 bin/KuGit.exe
task build

# 测试
go test ./internal/...
```

Go 方法的前端绑定由 `wails3 generate bindings -f '' -clean=true -ts` 生成，位于 `frontend/bindings`，修改 `RepoService` 的公开方法后需要重新生成。

## 发布

`build/publish.ps1` 负责构建安装程序、计算 SHA-256、用 Ed25519 私钥签名并写入 `cmd/server/releases.json`。私钥路径为 `build/.release-signing-key`，不会提交到仓库；程序内置对应公钥，签名校验失败时拒绝安装更新。自行分发时请生成自己的密钥对并替换 `internal/updater/updater.go` 中的公钥。

## 许可证

基于 [Apache License 2.0](LICENSE) 开源。
