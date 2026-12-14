# OpenCode Piggy

中文 | [English](README.en.md)

OpenCode Piggy 是一个自包含的 OpenCode V2 插件，让新版 Rust 原生桌宠 [piggy](https://github.com/CLICGGER-TYPES/piggy) 或旧版 [dsh-piggy](https://github.com/CLICGGER-TYPES/dsh-piggy) 随你在 OpenCode 里的工作成长。

插件订阅 OpenCode 服务端的公共事件，把工作记录映射成带稳定 ID 的事件，先异步写入本地持久发件箱，再通过 HTTP（支持单条与批量接口）投递给桌宠的官方工作事件接口。服务端事件对 OpenCode Desktop 和 TUI 一视同仁，两者共用同一个插件。

插件不注册模型工具，也不改动模型上下文。小猪由你自己启动；玩法、数值和存档都由游戏管理。

| 组件 | 要求 |
|---|---|
| OpenCode | V2，2.0.26 或以上 |
| 桌面小猪 | 推荐 Rust 原生版 [piggy](https://github.com/CLICGGER-TYPES/piggy)（工作事件接口默认开启）；同时兼容旧版 [dsh-piggy](https://github.com/CLICGGER-TYPES/dsh-piggy)（需加 `--work-events`） |
| 插件版本 | 0.3.0 |

## 快速开始

### 1. 安装插件

用 OpenCode V2 的命令行从 npm 安装正式版：

```sh
opencode plugin add opencode-piggy@latest
```

命令默认安装为全局插件并写入配置，不需要手动下载、解压或修改 JSON。重新加载项目后插件生效，Desktop 和 TUI 都不需要额外设置。插件只使用 Node 内置模块。

`latest` 跟随正式版本；要固定版本，安装 `opencode-piggy@0.3.0`。固定版本不会自动跳到下一个版本。从 `@next` 或固定 RC 版本升级时，先移除旧安装目标，再添加 `@latest`，队列会保留。不使用 npm 时，可以改用 GitHub 目标 `github:WolalaQAQ/opencode-piggy#v0.3.0::path:packages/opencode-piggy`，见[使用指南](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md#用命令行安装)。

### 2. 启动游戏

插件只负责投递，桌宠需要你自己打开：

- **新版 Rust `piggy`（推荐）**：直接启动 `piggy`（Windows 双击 `piggy.exe`，Linux 运行 `./piggy`）。本机工作事件接口默认开启，并在 `$DSH_HOME/dsh-piggy/desktop-app.json`（默认 `~/.dsh/dsh-piggy/desktop-app.json`）发布接口位置，插件会自动发现，便携版和安装版都无需手填路径。
- **旧版 Electron `dsh-piggy`**：工作事件接口默认关闭，启动安装版时在启动参数中加入 `--work-events`；从官方仓库源码运行时在 `apps/desktop` 目录执行 `npm run pack-game` 后再运行 `npx electron . --work-events`。

之后正常使用 OpenCode，你的工作会被投递给小猪。只想在某个项目里启用、离线安装发布包或自定义目录时，参见[使用指南](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md)。

## 离线与重试

事件先落盘再投递，已持久化的记录在游戏没打开时会保留，游戏重新启动后自动补投。插件在桌宠支持 `POST /events/batch` 时按批（单批最多 256 条）合并提交，旧版接口自动回退单条投递；遇到 `429` 限流按 `Retry-After` 自动退避，平时每 5 秒重试一次。

游戏的接收窗口是 7 天，超过窗口的事件会移入队列目录下的 `expired/` 保留现场并停止自动投递。事件只有在游戏确认提交或去重后才会从发件箱移除，重试始终使用原来的事件 ID，不会重复计数。

同一个 OpenCode 服务里的多个项目共用一个投递器，最后一个项目卸载插件时才停止。

## 目录与数据

未设置 `gameDirectory` 时，插件按以下顺序动态发现桌宠接口：

1. `$DSH_HOME/dsh-piggy/desktop-app.json`（默认 `~/.dsh/dsh-piggy/desktop-app.json`）中 `external.workEndpointDir` 指向的接口目录（覆盖新版 Rust `piggy` 的便携存档 `save-data/work-endpoint` 与自定义默认存档）。
2. 各系统默认数据目录下的活动完整存档（`owner-archive-selection.json`）与 `work-endpoint/`：

| 系统 | 默认游戏数据目录 | 插件队列目录 |
|---|---|---|
| Windows | `%LOCALAPPDATA%/Piggy`、`%APPDATA%/piggy` | `%APPDATA%/opencode-piggy-plugin` |
| macOS | `~/Library/Application Support/piggy` | `~/Library/Application Support/opencode-piggy-plugin` |
| Linux | `$XDG_DATA_HOME/piggy`（默认 `~/.local/share/piggy`） | `$XDG_CONFIG_HOME/opencode-piggy-plugin`（默认 `~/.config/opencode-piggy-plugin`） |

Linux 的 `XDG_DATA_HOME` 仅在值为绝对路径时生效。以上目录没有接口时，插件会继续检查旧数据目录 `dsh-piggy` 和 `dsh-piggy-desktop`。显式设置的 `gameDirectory` 优先；如果它仍指向旧接口，可以移除该选项以恢复自动发现。

队列的 `events/` 里只保存事件 ID、类型和时间，不含聊天内容、代码或工具输出。游戏自定义了数据目录，或想改队列位置时，参见[使用指南](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md#配置游戏目录与队列)。反馈问题时请不要分享游戏接口目录中的 `endpoint.json`，其中含本机认证令牌。

## 使用指南

[使用指南](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md)涵盖 CLI 安装与停用、项目级配置、离线安装、目录选项和排障；[发布指南](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/releasing.md)说明如何打包与发布。

## 开发

仓库只包含插件本身：

| 路径 | 内容 |
|---|---|
| `packages/opencode-piggy/` | 插件：事件映射、持久发件箱、官方接口发现与 HTTP 投递 |
| `scripts/` | 安装脚本、类型检查与打包 |

开发依赖只有 TypeScript 和 Node 类型，源码工具使用 Node.js 22.15 或以上：

```sh
npm install --ignore-scripts
npm run check
```

从源码直接启用插件时，可以在仓库根目录运行 `node scripts/install-opencode.mjs --global`，或用 `--project="/path/to/project"` 只为一个项目启用。版本变化见 [CHANGELOG](https://github.com/WolalaQAQ/opencode-piggy/blob/main/CHANGELOG.md)。

## 许可

[MIT](https://github.com/WolalaQAQ/opencode-piggy/blob/main/LICENSE)。
