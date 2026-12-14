# OpenCode Piggy

[中文](README.md) | English

OpenCode Piggy is a self-contained OpenCode V2 plugin that lets the native Rust [piggy](https://github.com/CLICGGER-TYPES/piggy) desktop pet or legacy [dsh-piggy](https://github.com/CLICGGER-TYPES/dsh-piggy) grow with your work in OpenCode.

The plugin subscribes to OpenCode's public server events, maps work records to events with stable IDs, writes them asynchronously to a persistent local outbox, then delivers them over HTTP (single or batch) to the pet's official work-event API. Server events work the same for OpenCode Desktop and the TUI, which share one plugin.

The plugin registers no model tools and does not change model context. You start the pet yourself; the game manages gameplay, values and saves.

| Component | Requirement |
|---|---|
| OpenCode | V2, 2.0.26 or later |
| Desktop pet | Recommended: native Rust [piggy](https://github.com/CLICGGER-TYPES/piggy) (work-event API enabled by default); also compatible with legacy [dsh-piggy](https://github.com/CLICGGER-TYPES/dsh-piggy) started with `--work-events` |
| Plugin version | 0.3.0 |

## Quick start

### 1. Install the plugin

Install the stable release from npm with the OpenCode V2 CLI:

```sh
opencode plugin add opencode-piggy@latest
```

The command installs a global plugin and writes the configuration for you; there is nothing to download, extract or edit by hand. Reload your project and the plugin takes effect; Desktop and the TUI need no extra setup. The plugin uses only Node built-in modules.

`latest` follows stable releases; to pin a version, install `opencode-piggy@0.3.0`. A pinned version does not move to the next one by itself. To upgrade from `@next` or a pinned RC, remove the old install target before adding `@latest`; the queue is preserved. Without npm, use the GitHub target `github:WolalaQAQ/opencode-piggy#v0.3.0::path:packages/opencode-piggy` instead; see the [usage guide](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md#用命令行安装) (Chinese).

### 2. Start the game

The plugin only delivers events; you open the desktop pet yourself:

- **Native Rust `piggy` (recommended)**: launch `piggy` directly (`piggy.exe` on Windows or `./piggy` on Linux). The local work-event API is enabled by default and publishes its endpoint path in `$DSH_HOME/dsh-piggy/desktop-app.json` (defaulting to `~/.dsh/dsh-piggy/desktop-app.json`), so both portable `save-data/` builds and standard installs are discovered automatically.
- **Legacy Electron `dsh-piggy`**: the work-event API is off by default, so add `--work-events` to the installed app's launch arguments, or run `npm run pack-game` followed by `npx electron . --work-events` in `apps/desktop` from source.

After that, use OpenCode as usual and your work is delivered to the pet. To enable it for one project only, install offline from a release archive, or customize directories, see the [usage guide](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md) (Chinese).

## Offline and retries

Events are written to disk before delivery; records already persisted are kept while the game is closed and delivered automatically when it starts again. When the pet supports `POST /events/batch`, the plugin submits up to 256 events per batch and falls back to single-event delivery on older builds. HTTP `429` responses trigger backoff using `Retry-After`; regular retries run every 5 seconds.

The game's acceptance window is 7 days; older events are moved into `expired/` inside the queue directory so they stay on disk without being retried. An event leaves the outbox only after the game confirms commit or deduplication, and retries reuse the original event ID so nothing is counted twice.

Projects in the same OpenCode service share one dispatcher, which stops when the last project unloads the plugin.

## Directories and data

Without an explicit `gameDirectory`, the plugin resolves the endpoint dynamically in this order:

1. `external.workEndpointDir` from `$DSH_HOME/dsh-piggy/desktop-app.json` (defaulting to `~/.dsh/dsh-piggy/desktop-app.json`), which covers portable `save-data/work-endpoint` and default profiles of native Rust `piggy`.
2. Active standalone archives (`owner-archive-selection.json`) and `work-endpoint/` under the default data directories below:

| System | Default game data directories | Plugin queue directory |
|---|---|---|
| Windows | `%LOCALAPPDATA%/Piggy`, `%APPDATA%/piggy` | `%APPDATA%/opencode-piggy-plugin` |
| macOS | `~/Library/Application Support/piggy` | `~/Library/Application Support/opencode-piggy-plugin` |
| Linux | `$XDG_DATA_HOME/piggy` (default `~/.local/share/piggy`) | `$XDG_CONFIG_HOME/opencode-piggy-plugin` (default `~/.config/opencode-piggy-plugin`) |

Linux uses `XDG_DATA_HOME` only when it is an absolute path. If none of the paths above has an endpoint, the plugin checks the legacy `dsh-piggy` and `dsh-piggy-desktop` data directories. An explicit `gameDirectory` takes priority; remove it to restore automatic discovery if it still points to an old endpoint.

The queue's `events/` stores only event IDs, types and timestamps, with no chat content, code or tool output. For a custom game data directory or queue location, see the [usage guide](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md#配置游戏目录与队列) (Chinese). When reporting issues, do not share `endpoint.json` from the game's endpoint directory, which contains a local authentication token.

## Guides

The [usage guide](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/opencode.md) (Chinese) covers CLI installation and removal, project-level configuration, offline installation, directory options and troubleshooting. The [release guide](https://github.com/WolalaQAQ/opencode-piggy/blob/main/docs/guides/releasing.md) (Chinese) explains packaging and publishing.

## Development

The repository contains only the plugin:

| Path | Contents |
|---|---|
| `packages/opencode-piggy/` | The plugin: event mapping, persistent outbox, official endpoint discovery and HTTP delivery |
| `scripts/` | Installer script, type check and packaging |

Development dependencies are TypeScript and Node types only, and the source tooling needs Node.js 22.15 or later:

```sh
npm install --ignore-scripts
npm run check
```

To enable the plugin straight from source, run `node scripts/install-opencode.mjs --global` in the repository root, or pass `--project="/path/to/project"` to enable it for one project only. See the [CHANGELOG](https://github.com/WolalaQAQ/opencode-piggy/blob/main/CHANGELOG.en.md) for version history.

## License

[MIT](https://github.com/WolalaQAQ/opencode-piggy/blob/main/LICENSE).
