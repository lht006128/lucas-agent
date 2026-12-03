# Pi Web

[中文文档](./docs/README.zh-CN.md) | [日本語](./docs/README.ja.md) | [Русский](./docs/README.ru.md)

Local browser UI for the [pi coding agent](https://github.com/earendil-works/pi). Pi Web uses the same local configuration and session files as pi, so you can browse and resume conversations, run agent turns, configure models and resources, and inspect project files from a browser.

## LUCAS 客户端

这个 fork 是一个**自带 pi 的独立客户端**：pi 的 settings、`review`/`audit` profile 和会话都在 app 自己的目录里，不需要往 `~/.pi/agent` 装任何东西。卸载（删掉源码目录，或走安装包的卸载）会带走程序本身，但**安装版的数据在 `%APPDATA%\LUCAS\agent`，不会被卸载掉**——想清干净就手动删这个目录。

```bash
npm install                 # 含 Electron
npm run build               # 生产构建；若 --webpack 在本机 OOM，用 npx next build
npm run desktop             # 桌面窗口
npm run desktop:dev         # 开发模式，不构建
```

> 构建注意：`npm run build` 走 `next build --webpack`（CI 与发布用），在本机可能因内存不足或 `EPERM: readlink` 失败；`npx next build`（Turbopack）实测 54 秒通过。两者产物都在 `.next/`，Electron 不关心用哪个。

**agent 目录**：默认 `<app>/runtime/agent`（桌面安装版是 `%APPDATA%\LUCAS\agent`，见下），首启动自动播种（`APPEND_SYSTEM.md`、`agents/review.md`、`agents/audit.md`、`agents/settings.json`、`settings.json`），播种过一次就永不覆盖。覆盖方式：

```
PI_CODING_AGENT_DIR > LUCAS_AGENT_DIR > LUCAS_DATA_DIR/agent > <app>/runtime/agent
```

**安装版的数据在用户目录，不在安装目录**：`electron/main.cjs` 把 Electron 的 `userData`（Windows 为 `%APPDATA%\LUCAS`）作为 `LUCAS_DATA_DIR` 传下去，会话、配置、密钥都落在 `%APPDATA%\LUCAS\agent`。安装目录（`%LOCALAPPDATA%\Programs\LUCAS`）升级时会被整个替换，数据放那里就会随升级一起消失。仓库里 `npm run dev` / `npm run desktop:dev` 仍用 `<repo>/runtime/agent`，与开发数据共用。

旧版本把数据写在安装目录 `runtime/agent`。新版本启动时会把那个目录搬到新位置（新位置已有内容则不动），但这只能救「就地换掉 `dist/win-unpacked` 里的 exe」这种情形：NSIS 安装包升级是先把 `resources/app` 删干净再铺新的，启动时那份数据已经不在了。已经丢的就是丢了，这个机制保证的是以后不再丢。

显式指定的目录（`PI_CODING_AGENT_DIR` / `LUCAS_AGENT_DIR`）不播种，所以 Docker 挂载、CI 测试夹具、已有 `~/.pi/agent` 的用户都不受影响；唯一例外是它正好指向**本次运行自己的目录**（源码跑是 `<app>/runtime/agent`，安装版是 `%APPDATA%\LUCAS\agent`），那种情况照常播种。写在这两个变量里的 `~`、`file://`、Git-Bash/WSL 的 `/c/...` 会先展开成真实路径再用，目录建不出来时会退回本应用自己的目录并在日志里说明。`LUCAS_DATA_DIR`（注意它给的是数据根，agent 目录在其下）和 `<app>/runtime/agent` 是本应用自己的位置，也照常播种。

## 定制内容

这个 fork 在原版 Pi Web 上做了五件事：LUCAS 品牌与插画主题、由 Pi Web 接管 `todo` 工具（面板可点、输入框上方常驻）、改文件后自动派 `review` 子代理、一轮结束后自动派 `audit` 子代理全量复查、Agents 面板清理已完成子会话。

**桌面客户端不需要任何安装步骤**：上面五样默认文件在首次启动时自动播种到 agent 目录（安装版为 `%APPDATA%\LUCAS\agent`）。两种情况下会动到已有内容：目标目录**没有** `settings.json` 时，新写的那份会带上旧 `~/.pi/agent/settings.json` 里的 `defaultProvider` / `defaultModel` / `defaultThinkingLevel`（否则空目录会落到一个没密钥的默认模型上）；**已有** `settings.json` 但缺 `defaultTools` 时，只把那一个键补进去，其余内容不动。

**首启动还会把你的 pi 凭据搬过来**：`~/.pi/agent` 里存在 `auth.json`、`models-store.json`、`models.json` 时，它们会被复制到新的 agent 目录（权限 600，已存在的文件不覆盖）。这是为了让一个空目录直接能用（没凭据时模型选择器是空的、每次提示都 401），但意味着**密钥会出现在第二个位置**。不愿这样就把 `PI_CODING_AGENT_DIR`（或 `LUCAS_AGENT_DIR`）指到你选定的目录——只要它不等于本次运行自己的目录，就不播种、也不复制凭据。

### 只在浏览器里跑（可选）

不想用 Electron、只想要网页版，或者想用自己已有的 `~/.pi/agent`：

```bash
npm run dev              # http://127.0.0.1:30141
```

这时一个空目录启动会播种到 `<app>/runtime/agent`。要改用你原本的 pi 数据目录，注意：**显式指定的目录不会被自动播种**，得把下面五样配置装进去（`npm run setup:lucas` 一次装齐），否则换个目录就等于换了规则和 profile：

```powershell
$env:PI_CODING_AGENT_DIR = "$env:USERPROFILE\.pi\agent"
npm run setup:lucas      # 装到上面指定的目录
npm run dev
```

只要原版行为、不要 LUCAS 的规则和 profile，就跳过 `setup:lucas`。

想反过来手动把 LUCAS 的五样配置装进 `~/.pi/agent`（老方式，带备份与合并保护）——这一条要先把上面两个变量清掉，否则装的是变量指向的目录：

```powershell
Remove-Item Env:PI_CODING_AGENT_DIR, Env:LUCAS_AGENT_DIR -ErrorAction SilentlyContinue
npm run setup:lucas      # 预览：npm run setup:lucas -- --dry-run
```

`setup:lucas` 把五样配置装进 agent 目录。两个覆盖变量的解析（`PI_CODING_AGENT_DIR` > `LUCAS_AGENT_DIR`）和应用完全一样，`~`、`file://`、`/c/...` 都会展开；但**默认值不同**：脚本装 `~/.pi/agent`（Windows 为 `%USERPROFILE%\.pi\agent`），因为它服务的是 pi 目录；应用自己用的是「源码跑 → `<app>/runtime/agent`，安装版 → `%APPDATA%\LUCAS\agent`」：

| 文件 | 作用 | 缺了会怎样 |
| --- | --- | --- |
| `APPEND_SYSTEM.md` | 全局追加规则（五阶段流程、中文回复、举一反三） | 规则不生效，行为退回原版 |
| `agents/review.md` | 自动复查用的 `review` profile（改文件后单个文件复查） | **自动复查静默不触发**，没有任何报错 |
| `agents/audit.md` | 结束审计用的 `audit` profile（一轮结束后全量复查，不限轮次） | 结束审计静默不触发 |
| `agents/settings.json` | `builtInEnabled` / `maxConcurrent`：不给这个文件，pi 认为内置子代理被关掉了 | **`review` 和 `audit` 都不派**，`Agent` 工具也不出现 |
| `settings.json` | 合并 `defaultTools`（`+grep`/`+find`/`+ls`；Windows 额外 `+powershell`、`-bash`） | 用回 pi 默认工具集 |

脚本只增不删：内容已一样就跳过，被覆盖的旧文件先备份成 `<文件名>.bak-<时间戳>`，`settings.json` 里已经显式禁用的工具（`-edit` 这种）不会被重新打开。

验证自动复查是否生效：让 agent 改一个工作目录内的文件，Agents 面板应出现一个 `review` 子会话；只回 `OK` 的不打扰主会话。

还有一个 `audit`：主 agent 结束一轮后（且这一轮确实改过文件），后台再起一个子代理把**整轮改动**从头检查一遍。它没有 `max_turns` 上限，想读多久读多久；同样只回 `OK` 时不打扰主会话，也不阻塞你继续提问。被中断（Escape）或报错结束的那一轮不审——那种情况半成品会被当成已完成。

**[Try the interactive demo →](https://agegr.github.io/pi-web/)** The real Pi Web UI runs entirely in your browser, with sample sessions, files and models. There is nothing to install; replies are pre-written and no model is called.

![Pi Web displaying a pi session with structured Markdown, tool calls, and project navigation](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## Features

- **Session workspace**: browse, resume, rename, export, and delete conversations grouped by project, with running state, context usage, cost, and compaction details.
- **Two ways to branch**: **New session** creates an independent session file from an earlier message; **Edit from here** creates a branch inside the current session.
- **Project file tools**: browse and upload files, inspect Git diffs, and preview source, Markdown, images, audio, PDFs, and DOCX files with automatic refresh.
- **Git worktrees**: switch checkouts from the sidebar while keeping sessions from the same repository grouped together.
- **Web-based configuration**: manage provider login and API keys, models, model tests, plugin packages, and skills without leaving Pi Web.
- **English, Simplified Chinese, and Traditional Chinese UI**: Pi Web follows the browser language initially. Change it under Settings → General → Language.

## Quick Start

Pi Web requires Node.js 22.19.0 or newer. Check your version with `node --version`, then run:

```bash
npx @agegr/pi-web@latest
```

The CLI opens a browser after the server is ready. If it does not, open [http://127.0.0.1:30141](http://127.0.0.1:30141). Pi Web listens only on `127.0.0.1` by default.

If no model provider is configured yet, open the **Models** panel to sign in or add an API key.

To install the `pi-web` command globally:

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

Commands:

```bash
pi-web version          # print the installed version
pi-web status           # list running servers
pi-web stop [--port N]  # stop a running server
pi-web open [--port N]  # open a running server in the browser
pi-web update [--check] # update a global npm install
```

To update, run `pi-web stop`, then `pi-web update` (or run the same install command again). To uninstall, run `npm uninstall -g @agegr/pi-web`.

## Configuration

For port and hostname, command-line options override the corresponding environment variables. Either `--no-open` or `PI_WEB_NO_OPEN=1` disables automatic browser opening. Run `pi-web --help` (or `-h`) to print startup options and exit without starting the server. Unknown options exit with an error.

| Option or environment variable | Purpose | Default |
| --- | --- | --- |
| `--help`, `-h` | Print startup options and exit | — |
| `--port <port>`, `-p <port>`, or `PORT` | Server port | `30141` |
| `--hostname <host>`, `-H <host>`, or `PI_WEB_HOSTNAME` | Bind hostname | `127.0.0.1` |
| `--no-open` or `PI_WEB_NO_OPEN=1` | Do not open a browser automatically | Browser opens |
| `PI_WEB_APP_NAME` | PWA manifest `name` and `short_name`; surrounding whitespace is trimmed, empty values use the default | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Disable Pi Web update checks | Unset |
| `PI_WEB_ALLOWED_HOSTS` | Additional exact proxy or custom hostnames, comma-separated | Unset |
| `PI_WEB_PASSWORD` | Enable browser password login; API clients may use Basic Auth with username `pi` | Authentication disabled |
| `PI_WEB_IDLE_TIMEOUT_MS` | Session idle timeout in milliseconds, up to `2147483647`; `0` disables idle shutdown; invalid or out-of-range values use the default | `600000` (10 min) |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | How long extensions get to handle `session_shutdown` before a closing session is disposed anyway, in milliseconds up to `2147483647`; `0`, invalid or out-of-range values use the default | `5000` (5 s) |
| `PI_CODEMODE_MAX_WORKERS` | pi's limit on codemode scripts running at once, shared by every session and subagent in the server; pi's own default is `2`, and pi-web sets `8` when the variable is unset or empty. Each script may use up to 256 MB | `8` |

Set `PI_WEB_APP_NAME` before starting the server (for example, `PI_WEB_APP_NAME='Work Pi' pi-web`). After changing it, restart the server to serve the new manifest; no rebuild is required. Updates to the name of an already installed PWA are managed by the browser and are not guaranteed to appear immediately. This does not change the page title or icons.

For example:

```bash
pi-web --help
pi-web -p 8080 -H 0.0.0.0 --no-open
```

### Remote Access

Binding to a non-loopback address exposes an agent that can execute high-privilege actions. On a trusted LAN, require a long random password:

```bash
PI_WEB_PASSWORD='a-long-random-password' pi-web --hostname 0.0.0.0
```

Password authentication does not encrypt the connection. Do not expose Pi Web over plain HTTP to the internet; use HTTPS through a trusted reverse proxy or a trusted VPN. If a reverse proxy sends an external hostname, add that exact name to `PI_WEB_ALLOWED_HOSTS`. This allow-list does not change the address Pi Web binds to.

With many chats, terminals or file previews active at once, plain HTTP limits the browser to six connections and requests start to wait; see [Serving Pi Web over HTTP/2](./docs/http2.md).

### Docker

Each release publishes an image to `ghcr.io/agegr/pi-web`. See [Running Pi Web in Docker](./docs/docker.md) for it, the Compose example and which volumes to keep.

### HTTP Proxy

Server-side model and API requests honor the standard `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` environment variables.

On macOS or Linux:

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @agegr/pi-web@latest
```

On Windows PowerShell:

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @agegr/pi-web@latest
```

## Notes

- **Agent data**: the source tree keeps pi data in its own `runtime/agent` directory; the installed desktop client keeps it in `%APPDATA%\LUCAS\agent`, because an install replaces `resources/app` wholesale. Either way it is seeded on first start (sessions live under `sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl`). Overrides, in this order: `PI_CODING_AGENT_DIR`, then `LUCAS_AGENT_DIR`, then `LUCAS_DATA_DIR` (the shell sets it to Electron's `userData`). A configured directory is used as given and not seeded — unless it points at one of those two own locations, which are seeded either way.
- **Filesystem access**: Pi Web must be able to read the agent data directory and the working directories recorded by its sessions. Run Pi Web in the same filesystem environment as pi when sharing existing sessions.
- **Shared configuration**: the Models panel uses pi's model, settings, and credential storage, so changes are visible to both interfaces. An open session applies a saved edit of its model when you select the model again.
- **File access boundary**: the file browser is limited to working directories selected in Pi Web and project or session roots it already knows about; it is not a general filesystem browser.
- **Git worktrees**: see [Worktrees in Pi Web](./docs/worktrees.md) for switcher visibility, worktree creation, and removal behavior.
- **Integration hooks**: apps that embed Pi Web can replace the session row's context menu, and server-side pi extensions can keep a session from idle shutdown; see [Integration Hooks](./docs/integrations.md).

## Development

```bash
npm install
npm run dev
```

The development server runs at [http://127.0.0.1:30141](http://127.0.0.1:30141). Run the common checks with:

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

Do not run `next build` or `npm run build` during normal development. It writes to `.next/` and can interfere with the development server; leave builds for release work.

Before starting on a feature, read [Contributing](./CONTRIBUTING.md) for what is in scope and the pull request checklist.

Contributor guides: [Internationalization](./docs/i18n.md) and [Release process](./docs/release.md).

## Repository Layout

```text
app/             Next.js UI and API routes
components/      React UI components
hooks/           Client state and interaction hooks
lib/             Session, agent, model, file, Git, and security logic
public/          Static assets and PWA files
bin/             npm CLI entrypoint and launch option parsing
docs/            Focused user and contributor guides
demo/            Static browser demo published to GitHub Pages (see demo/README.md)
```

See [AGENTS.md](./AGENTS.md) for the architecture notes, API routes and topic notes.

## License

[MIT](./LICENSE)
