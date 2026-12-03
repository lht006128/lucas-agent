# Studio front end (`app/studio`)

The window LUCAS actually opens. `electron/main.cjs` loads `${url}/studio`; the older
interface stays reachable at `/` and is untouched by this area.

Studio shares the server with `/` — the same routes, the same `useAgentSession` engine,
`components/TodoCard`/`TodoDock` and the same pure helpers (`lib/session-tree.ts`,
`lib/draft-store.ts`, `lib/todo-details.ts`). It deliberately does **not** use the old
screen's CSS classes for its own layout: `studio.css` / `studio-chat.css` /
`studio-settings.css` / `studio-panel.css` define their own `--s-*` tokens and `.s-*`
components. Beware, though, that `app/layout.tsx` still loads `globals.css`,
`settings.css`, `sidebar.css` and `sidebar-menu.css` for every route: those global tokens
and class names are present here too, and studio aliases some of them (`--s-ui` etc.).
A global-name collision can therefore bite; that is why new studio markup uses the `.s-*`
namespace rather than reusing an old class.

It reuses components that are self-contained: `components/SidebarIcons.tsx`,
`components/FileIcons.tsx`, `components/MarkdownBody.tsx`, `components/TodoCard.tsx`,
`components/TodoDock.tsx`. Two are deliberately borrowed whole from the old screen
because one implementation is what keeps behaviour identical on both screens:
- the extension dialogs (`ExtensionDialog`, `ExtensionCustomPanel`), exported from
  `components/ChatWindow.tsx` — the cost is that importing them pulls ChatWindow's module
  graph into this route;
- `components/FileViewer.tsx` for file preview — its `.file-viewer-*` CSS comes from the
  root-loaded `globals.css`, and its `onAtMention`/`onMentionLines` callbacks keep the
  studio's line-quote bridge.

A change to any of those has to keep the traps below true.

## Files

```
app/studio/
  layout.tsx              StudioLayout: I18nProvider → ToastProvider → SessionsProvider
                          → ProjectPickerProvider → StudioShell
  page.tsx                home: composer + recent sessions (Suspense around useSearchParams)
  settings/page.tsx       Settings shell + all eight sections (Appearance, Tools, Models,
                          供应商, Skills, Plugins, Agents, MCP)
  settings/mcp-add.tsx    MCP add: parses the paste with the importer, asks for its fields
  settings/providers.tsx  Settings › 供应商 › 自定义: models.json's providers (add/edit/delete,
                          discover models; the import list has a filter and select-all)
  settings/builtin-providers.tsx  Settings › 供应商 › 内置: pi's own providers, credentials only
  settings/sections.tsx   Skills (search + install) / Plugins (install + update) / Agents / MCP
                          (list, test, sign-in; the add pane lives in mcp-add.tsx)
  settings/profile-editor.tsx  the subagent profile form (one dialog)
  settings/trust-row.tsx  Settings › MCP › trust: the one place a project folder is trusted
  session/[id]/page.tsx   resolves the SessionInfo, then mounts SessionView (never a null session)
  shell/StudioShell.tsx   grid, resizable + collapsible rail, mobile drawer, PageHeader
  shell/TitleBar.tsx      the frameless window's own bar: drag strip + − □ × (desktop only)
  shell/shortcuts.ts      ⌘, settings and Ctrl+Alt+N (the old screen's isNewSessionShortcut);
                          ⌘B (rail) and ⌘K (search) live in Sidebar/StudioShell
  shell/project-picker.tsx  owns the one DirectoryDialog; a pick becomes the window's project
  shell/Sidebar.tsx       the session list, built by buildSessionTree + archive/rows from lib/session-tree
  chat/SessionView.tsx    the conversation: useAgentSession + transcript + composer + the `@`/`/` menus + the draft
  chat/BranchPicker.tsx   the forks on the path to the shown leaf, and switching to another one
  chat/ContextMeter.tsx   the header's context-window bar and the session's numbers
  chat/ThinkingSlider.tsx the reasoning-level slider beside the composer (drag, click, ←/→)
  chat/ReviewLevelPicker.tsx  the review-level chip: per-project low/mid/max through
                          /api/review-level, menu floating above the composer
  chat/SubagentCompanion.tsx  the header chip: hover lists this session's subagent runs
  panel/SubagentTranscript.tsx one run's transcript for the side panel (thinking, tools, images)
  panel/RightPanel.tsx    files (tree, the old screen's FileViewer: image/HTML/Word/PDF/
                          Markdown/table/diff/code preview + line quote; a change list split
                          into 已暂存/未暂存 with per-file stage/unstage), a terminal that
                          outlives a tab switch, the session's subagent runs (the agents
                          tab renders `SubagentTranscript` in place), and the commit
                          history tab
  panel/GitHistory.tsx    the 提交 tab: commits with lane graph and refs, paged by a cursor
                          the server confirms (`hasMore`), one commit's files each with
                          its own patch, and cherry-pick/revert/detached-checkout behind
                          a confirm dialog
  data/composer-bridge.ts module-level registry: the panel calls `composerBridge.insert`,
                          which the mounted `SessionView` swaps for its own inserter
  chat/ComposerFrame.tsx  the shared composer box (auto-grow, drop target, send/stop)
  chat/ToolCall.tsx       ToolCallRow: one tool call, collapsed line or expanded input/result
  chat/subagent-report.ts the one rule for stripping a background report's preamble
  data/sessions.tsx       SessionsProvider: catalog, running/awaiting poll, unread, ui-state writes
  ModelPicker.tsx         the model chip and its popover (the reasoning level is the slider below)
  use-models.ts           the catalogue and the remembered choice, for the studio's own screens
  ui/controls.tsx         Button, IconButton, Switch, Segmented, Spinner, SettingRow
  ui/overlay.tsx          Popover, Menu, Dialog, ConfirmDialog, ToastProvider
  ui/icons.tsx            the icons SidebarIcons does not have
  ui/DirectoryDialog.tsx  /api/cwd/browse picker
  git/GitControls.tsx     the branch chip + menu: checkout, commit, sync, worktree
  studio.css              tokens, controls, shell, sidebar, composer, git chip
  studio-chat.css         transcript, tool cards, thinking, palette
  studio-settings.css     settings and the directory picker
  studio-panel.css        the right-hand panel: tree, file view, terminal
scripts/check-studio.mjs               paint + transcript check (needs a running server)
scripts/check-prompt.mjs              one real prompt through a fresh session (costs tokens)
scripts/check-studio-interactions.mjs  click-through check: rail, theme, pickers, palette
app/api/git/actions/route.ts  GET branches|log(limit,skip,ref)|show(hash) |
                              POST checkout|commit|fetch|pull|push|stage|unstage|
                              checkout-detached|cherry-pick|revert
lib/git-actions.ts            execFile git runner behind the allowed-root gate; ref/hash/
                              path arguments are validated so none can become an option
lib/commit-graph.ts           pure lane layout for the commit graph (no ASCII parsing)
lib/agent-dir.mjs             where the agent directory is: PI_CODING_AGENT_DIR >
                              LUCAS_AGENT_DIR > LUCAS_DATA_DIR/agent > <app>/runtime/agent
lib/lucas-runtime.ts          points PI_CODING_AGENT_DIR there before the SDK loads and
                              seeds the templates plus a previous pi install's credentials
                              (never overwriting; see the seeding rule below)
electron/main.cjs             the window, the server child process, app.setName("LUCAS") and
                              the userData → LUCAS_DATA_DIR handoff, plus the legacy move
scripts/shot.mjs                       screenshots of the two screens, light and dark
scripts/live-turn.mjs                  real model turn: one tool call, then the reply (costs tokens)
scripts/live-review.mjs                real review loop: the model delegates to `review` (costs tokens)
scripts/live-extension.mjs                real extension: a blocking dialog is shown and answered
scripts/fixtures/studio-probe-extension.ts  the probe that script installs, then removes
scripts/check-desktop.mjs              the frameless shell over CDP (needs --remote-debugging-port)
scripts/shot-window.ps1                a screenshot of the real desktop window
```

A custom OpenAI-compatible endpoint is a provider in `<agent-dir>/models.json`
(`{ providers: { name: { api, baseUrl, apiKey, models: [...] } } }`); `PUT
/api/models/default` with `{cwd, provider, modelId}` writes the default model into the
agent's `settings.json`, which is the same key the seeded install uses.

`electron/main.cjs` decides that this area is the window: it loads `${url}/studio`, and
`/` keeps serving the older interface. The window is **frameless** (`frame: false`):
`shell/TitleBar.tsx` draws the bar and `electron/preload.cjs` bridges its three buttons
over `lucas:window`.

**Data lives in the user's folder, not the install folder.** The shell calls
`app.setName("LUCAS")` (so `userData` is `%APPDATA%\LUCAS`, not this fork's package name)
and passes it as `LUCAS_DATA_DIR`; `lib/agent-dir.mjs` then puts the agent directory at
`<userData>/agent`. An install replaces `resources/app` wholesale, so sessions, prompts
and credentials written there would die with every upgrade — the unpacked build the
developer runs is rebuilt the same way. A repo run (`--dev`) still uses
`<repo>/runtime/agent` so it shares data with `npm run dev`. On first launch the shell
moves a legacy `<app>/runtime/agent` into the new place (copy, then delete, and a
half-finished copy is removed so the next launch retries).

## Traps worth keeping

- **The frameless window needs controls on every page, but Studio's bar appears only
  after hydration.** `main.cjs` injects a minimal strip on `did-finish-load` and
  `did-navigate-in-page`, keyed on `location.pathname` — never on `.s-titlebar` existing,
  which is false at load time and would stack a second set of buttons over the real ones.
  Without it, the browser-password login screen is a window closable only with Alt+F4.

- **Theme tokens belong on `:root`, not `.st-root`.** Popovers, dialogs and toasts are
  `createPortal(...)` children of `document.body`; a custom property declared on an
  ancestor of the portal never reaches them, so every `background: var(--s-bg)` silently
  resolves to nothing and the menu renders as bare text over the page. Portalled nodes
  carry `.s-layer`, which re-declares the font aliases (`--s-ui`, `--s-mono`) because a
  font token is not inherited through the portal either — that duplicate is deliberate.
- **`:root` aliases means Studio follows the app palette** (`--bg`, `--text`, `--accent`),
  which is what makes the fifteen themes, light/dark and the contrast pair apply here.
  Never hardcode a surface colour in this area.
- **`useAgentSession` treats a null `session` as a new one.** `session/[id]/page.tsx`
  resolves the record first and only then mounts `SessionView`, which keys on the id.
- **The streaming bubble is gated on `isStreaming`, not on `streamingMessage`.** The
  store keeps the last message after commit; drawing it beside `messages` shows the reply
  twice.
- **`GET /api/sessions?summary=1` does not carry `sessionUiStateRevision`.** Poll
  `/api/agent/running` for that revision plus the live running/awaiting ids (the list
  response also has them, as of the moment it was built), and re-read the catalog only
  when `sessionListVersion` changes.
- **A hidden rail must be `inert`**, or Tab walks into off-screen buttons. In a narrow
  window the rail is a drawer, so the inert condition is `narrow ? !drawer : railHidden`.
- **Popover placement measures its natural height, not `offsetHeight`.** `offsetHeight`
  reports the height the *previous* inline `maxHeight` already clamped it to, so the next
  placement would compute a top from a shrunken box; `overlay.tsx` reads `scrollHeight`
  and caps it with the same numbers it writes back: `min(max(120, room), viewportH - 16, viewportH * 0.6)`
  — the 120px floor keeps a tiny panel usable, so "restoring" the formula without it
  shrinks short panels.
- **`scripts/check-studio*.mjs` navigate with `domcontentloaded`.** The sidebar polls every
  three seconds, so Playwright's `networkidle` waits forever.
- **The composer's caret is reported by `ComposerFrame` (`onCaret`), not read back after
  `onChange`.** A frame-deferred read races React's write and misses a paste; the `@`
  menu needs the caret to know which token is being completed. `page.fill()` leaves the
  caret at 0 in Chromium, which is why the checks type instead.
- **The composer owns the draft** (`lib/draft-store`, keyed by session id) and writes
  only after the restore effect has run; writing on the first paint would store an empty
  string over the draft it is there to bring back.
- **The right panel reuses the old screen's pieces where they are already components:**
  `TodoCard`/`TodoDock` take `TodoDetails` straight from a `todo` tool result, and the
  file panel speaks the same path-scoped routes `/api/files/<path>?type=list|read` and
  `/api/git/status`. Each row is `{ filePath, status, code }`: the letter the pane shows is
  `code` (`M`/`A`/`D`), and `status` is the long word (`modified`/`untracked`). xterm keeps its own
  background, so it is handed the theme's `--bg`/`--text`; a transparent one renders
  black on a light page.
- **The subagent switch is seeded, not inferred.** `agents/settings.json`
  (`{builtInEnabled: true}`) is what makes the shipped `review`/`audit` profiles reachable;
  without it pi never offers the `Agent` tool and the review loop is dead on arrival.
  It is written whenever it is missing (so an upgraded directory gets it too); turning the
  feature off is `builtInEnabled: false` in that file, which Settings › 子 Agent writes.
- **A pty outlives a component that unmounts mid-request.** The terminal deletes its
  terminal id if the POST resolves after the effect's cleanup already ran — and it is
  only mounted from its first tab visit, so opening the panel does not spawn a shell.
- **A dialog scrolls its body, never its buttons.** `.s-dialog` caps at `86vh` and lets
  `.s-dialog-body` overflow; the subagent profile form is 13 rows and put its own buttons
  off-screen before that.
- **A profile `PUT` writes the whole object.** The editor spreads the loaded profile and
  overrides only what it edits, or `codemode`/`color`/`isolation` would silently reset to
  their defaults on every save.
- **One project switcher, one 新建会话 door.** The rail shows the project this window is on
  (the open session's folder, else the remembered one) as a chip; that chip and the
  composer's chip both open `ui/DirectoryDialog` through
  `shell/project-picker.tsx`, which owns the only instance of it — a pick becomes the
  window's project and lands on a new session there. The home screen says which one it is
  showing: a folder no session lives in yet is announced as 新建项目 with a badge,
  everything else as 新建会话 — that label is computed from the session catalogue, so it
  is only trusted once the list actually loaded (`!loading && listError === ""`) — during
  the initial load, every folder would otherwise briefly read as a new project. Two side-by-side
  buttons (新建会话 / 打开项目…) were tried first and read as two answers to one question.
- **The folder picker is a browser, not a child list**: an editable path (any case, `~`,
  drive letters), a clickable breadcrumb (UNC included), every drive (asked for once from
  the bare root — a listing never carries them), the projects this window has used,
  per-row “选它”, and “在此处新建文件夹”. Creating a folder walks into it — that is
  “new project” in one gesture. A jump is ticketed: only the newest may paint, closing
  bumps the ticket, and a failed jump clears the listing *and the breadcrumb* together so
  the footer can never commit a folder the rows do not show. 确定 walks into a typed path
  and then commits it, so the field never needs an Enter first.
- **Git lives in the composer, not a separate page** (`git/GitControls.tsx`): the branch
  chip renders only when `/api/git/actions?action=branches` says the folder is a repo.
  Its menu is the VS Code-shaped one — local + `origin/` branches to switch, 查看变更
  (only where a panel exists), 提交, 同步 (fetch/pull/push), 新建 worktree. The old app's
  “branch switcher” was really a worktree switcher; this one actually runs `git checkout`
  through `POST /api/git/actions`. All git calls are `execFile` with separate argv and
  the allowed-root gate — never a shell. A probe is ticketed by cwd so a late reply from
  the previous folder cannot paint its branches, and fetch/pull/push do not fire the
  caller's `onBranchChanged`; only working-tree changes do (checkout, commit, and a
  newly created worktree).
- **The composer field has no focus ring of its own**: `.st-root :focus-visible` has
  higher specificity than `.s-composer-input`'s `outline: 0`, so it needs an explicit
  `.st-root .s-composer-input:focus-visible { outline: none }`. The whole frame still
  lights up through `.s-composer:focus-within`, which is the intended feedback.
- **File preview reuses the old `FileViewer` whole**, not a second implementation:
  it is self-contained (its CSS lives in the root-loaded `app/globals.css`), and its
  `onAtMention` / `onMentionLines` callbacks keep the studio's line-quote bridge. The
  studio's previous mini `FileView` only handled images and plain text — HTML, Word,
  PDF, tables and diff all came from the same component on the old screen.
- **A subagent run opens in the side panel, never as a page jump or a sidebar row**:
  the conversation header's companion chip (`chat/SubagentCompanion.tsx`) lists this
  session's own runs on hover; picking one switches the right panel to its agents tab and
  renders that run's transcript (`panel/SubagentTranscript.tsx`, real thinking / tool
  cards / images). The sidebar deliberately draws no child rows — a session's family
  belongs in the header, not in the project list. The chip opens on hover and is pinned
  by a click; closing waits ~220 ms so the pointer can cross the gap into the list.
- **TodoCards are not drawn in the transcript** (`SessionView`): only the plan docked
  above the composer (`TodoDock`) is shown, so the conversation stays readable. The
  `todo` tool-call block is filtered out in both the committed and streaming paths.
- **Evidence lives with the tool call**: `chat/ToolCall.tsx` renders the `image` blocks
  of a `read` result as always-visible thumbnails (`ImagePreview`) — a read image is
  the evidence, not an expandable detail. It also recognizes `pi-web-subagent` details
  for the "open full transcript" control. Written files are listed under the last reply
  via `TurnWrittenFiles` + `extractTurnWrittenFiles`, and markdown links/attachments
  open through `RightPanel`'s `openFileRequest` prop instead of a new tab.
- **The auto verifiers are ordinary child sessions, and only `max` fires them**: at the
  default level `lib/subagent-extension.ts` sends `review` after a turn's first edit and
  `audit` at run end (no `max_turns`); the studio only labels them 自动复查 / 结束审计 —
  in the Agents list and the header chip, never as a sidebar row. Do not change those
  profiles or the seeding rule.
- **The review level is per project, and below `max` the harness dispatches nothing**
  (`lib/review-level-shared.ts` for the vocabulary, `lib/review-level.ts` for the store,
  `app/api/review-level/route.ts` for `GET ?cwd=` and `PUT { cwd, level }`). `mid` and `low` instead add a
  guideline to the system prompt in `before_agent_start`, telling the model it owns the
  decision and may call `Agent` with `subagent_type: "review"` / `"audit"` itself — so a
  session at those levels can legitimately show no verifier at all. Two things this
  arrangement depends on: the guideline is appended whenever at least one of the two
  profiles is available (the unavailable one's sentence is simply left out, so a project
  with only `review` gets a review hint and no audit hint), and `max` must stay the
  default for a project that never chose a level. The chip is
  `chat/ReviewLevelPicker.tsx`. State lives in
  `<agent dir>/pi-web-review-levels.json`, keyed by `projectIdentityKey`; a corrupt file
  is read as "no overrides" but refuses to be overwritten, because writing an empty state
  over it would erase every project's choice.
- **Settings › 供应商 has two lists, and they write to different places**
  (`settings/builtin-providers.tsx`, `settings/providers.tsx`). The built-in list is the
  providers pi ships (`/api/auth/providers`); only their credential is stored, through
  `/api/auth/api-key/[provider]` (POST/DELETE) and `/api/auth/login/[provider]` (the SSE
  flow). The custom list is `models.json`: the old `/` screen still ships
  `components/ModelsConfig.tsx` for the same file, so a change to the write contract has
  to keep both screens in sync. `PUT /api/models-config`
  writes the whole file — read-modify-write — and `POST /api/models/refresh` afterwards
  is what makes the picker see it. "From the endpoint" uses `POST /api/models-config/discover`,
  which also proves the URL and key. A provider in neither list cannot be reached from the
  studio at all, which is why omitting the built-in list left Anthropic/OpenAI/DeepSeek
  invisible with no way to enter a key.
- **The import list works on what the filter shows** (`provider-select-all`): a provider
  can serve hundreds of models, so "全选" must not add rows the user cannot see. It sets
  every *visible* row and its label flips to "取消全选" only when all of them are already
  picked.
- **The reasoning level is a slider, not a menu entry** (`chat/ThinkingSlider.tsx`): the
  level changes often and mid-sentence, and a choice two clicks deep is a choice nobody
  makes. It is a `role="slider"` with pointer capture for dragging plus ←/→/Home/End, and
  it renders nothing when the model offers fewer than two levels.
- **A summary listing defers only a file the index has never seen** (`lib/session-list-scanner.ts`):
  `deferDetails` reads header + stat and leaves the transcript fields empty, so a change to a
  *known* file (a rename appends `session_info`) must still be rescanned — otherwise the
  sidebar gets a row with no `name` and no `firstMessage` and renders it as “新会话” right
  after the user renamed it. The incremental path is cheap: it resumes at the previous offset.
- **`docs/agents/studio-frontend.md` is where the studio's own files are listed**; that list
  also contains `lib/agent-dir.mjs`, `lib/lucas-runtime.ts` and `electron/main.cjs`, because
  the data-directory rule this area depends on lives there.
- **`eslint.config.mjs` ignores build output** (`dist/`, `.next/`, `out/`, `runtime/`,
  `test-results/`, plus `demo/`): without that, every packaging run turned `npm run lint`
  into thousands of errors about generated files.
