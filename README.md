# nvim-editor-mcp

MCP server bridging tool calls to Neovim editor actions via RPC.

Exposes Neovim operations (open files, run Lua, diagnostics, quickfix,
notifications) as [Model Context Protocol](https://modelcontextprotocol.io/)
tools, so AI agents can drive your editor — whether spawned directly from
Neovim or orchestrated alongside Neovim in a **Herdr** workspace.

## Pi Agent Extension & Package

This repository is also a native [Pi Agent](https://pi.dev) package and extension.

### Installation in Pi

You can install the extension either globally (available across all sessions) or locally for a single project.

#### 1. Install Locally (from this directory)

- **Global install** (persists in `~/.pi/agent/settings.json`, available in all projects):
  ```sh
  pi install ./
  ```
- **Project-level install** (persists in `.pi/settings.json` for current project only):
  ```sh
  pi install -l ./
  ```
- **Try for one session without installing**:
  ```sh
  pi -e ./extensions/index.ts
  ```

#### 2. Install from Git Remote

- **Global install from GitHub**:
  ```sh
  pi install git:github.com/gierdo/nvim-editor-mcp
  ```
- **Install a specific branch, tag, or release**:
  ```sh
  pi install git:github.com/gierdo/nvim-editor-mcp@v0.1.2
  ```
- **Project-level install from Git**:
  ```sh
  pi install -l git:github.com/gierdo/nvim-editor-mcp
  ```

#### Managing the Package

- Inspect installed packages: `pi list`
- Update all git/npm packages: `pi update --extensions`
- Remove the package: `pi remove git:github.com/gierdo/nvim-editor-mcp` (or `pi remove ./`)

### Extension Features

The Pi extension provides a deep bi-directional bridge between Pi and Neovim:

- **Zero-config MCP Server**: Auto-registers `nvim-editor-mcp` via `pi.registerMcpServer` and inherits the agent's Herdr topology.
- **Proactive Editor Context**: Injects active buffer, cursor location (`line:col`), total lines, and modified status into `<active_editor_context>` before every agent turn.
- **Command-Triggered Follow Edits**: Follow code changes made by Pi directly into Neovim on demand using `/follow` or `/nvim follow` (with interactive file selection via `/follow select`, history via `/follow list`, and opt-in auto-following with `/follow auto on`).
- **Command-Triggered Quickfix Sync**: Parses compiler and test failures from `bash` runs (`pytest`, `tsc`, `cargo`, `go`, etc.) and loads them into Neovim's quickfix list (`:copen`) on demand using `/qf` or `/quickfix` (with opt-in auto-syncing via `/qf auto on`).
- **Dirty Buffer Protection**: Checks if Neovim has unsaved buffer modifications before file edits and triggers `:wall`.
- **Turn Notifications**: Displays a notification in Neovim (`vim.notify`) when Pi finishes an autonomous run.
- **Status Bar Indicator**: Shows active connection status in Pi's status bar via `ctx.ui.setStatus`.
- **Interactive Slash Commands**:
  - `/follow` (or `/nvim follow`) - Navigate Neovim to the file and line of the latest edit made by Pi.
  - `/follow select` - Interactively select from recent edits to open in Neovim.
  - `/follow list` - List recent file edits made by Pi in the session.
  - `/follow auto [on|off]` (or `/nvim autofollow`) - Toggle automatic following on edit.
  - `/qf` (or `/quickfix`, `/nvim qf`) - Load recent test or compiler errors into Neovim quickfix list (`:copen`).
  - `/qf list` - View parsed test/compiler errors in Pi without touching Neovim.
  - `/qf clear` - Clear recorded error findings.
  - `/qf auto [on|off]` (or `/nvim autoqf`) - Toggle automatic quickfix syncing on failure.
  - `/nvim status` - Inspect attached socket, active file, cursor position, auto-follow status, and open buffers.
  - `/nvim select` - Interactive instance switcher modal (`ctx.ui.select`).
  - `/nvim open <path> [line]` - Open a file at a specific line in Neovim.
  - `/nvim diags [path]` - Fetch and display LSP diagnostics in Pi.
  - `/nvim lua <expr>` - Evaluate arbitrary Lua expressions.
- **Rich Tool Renderers**: Formats `mcp__nvim-editor-mcp__*` tools with color-coded diagnostic tables and status badges in Pi's terminal UI.

## Installation

Requires [uv](https://docs.astral.sh/uv/) and Python ≥ 3.11.

```sh
uv tool install .
```

This puts `nvim-editor-mcp` on your `PATH`.

## Usage

```sh
# Auto-discover socket (via $NVIM, Herdr topology, or cwd matching)
nvim-editor-mcp

# Explicit socket path
nvim-editor-mcp --socket /tmp/nvim.sock

# Show a Vim message whenever the MCP performs an action
nvim-editor-mcp --notify
# Or via environment variable: NVIM_MCP_NOTIFY=true nvim-editor-mcp
```

The server runs in stdio MCP mode. If no `--socket` is given and `$NVIM` is
unset, the server starts without an active connection and lazily resolves the
target Neovim instance on the first tool call (or via `attach_nvim`).

## Herdr Integration & Workflow

`nvim-editor-mcp` has first-class integration with **Herdr**, enabling
multi-pane workflows where coding agents and Neovim instances run side by side
in organized workspaces and tabs.

### How It Works

When multiple Neovim instances are running across the system, `nvim-editor-mcp`
inspects each discovered socket and queries the active Herdr session
(`$HERDR_SOCKET_PATH`) to collect rich context for every editor instance:

- **Working directory (`cwd`)** and **open buffers** from Neovim.
- **Herdr topology (`pane`, `tab`, `workspace`)** from the instance's
  `HERDR_PANE_ID`, `HERDR_TAB_ID`, and `HERDR_WORKSPACE_ID` environment
  variables, cross-referenced against a live Herdr `session.snapshot` so moved
  panes and human-readable workspace/tab labels stay accurate.

Example output from `list_nvim_instances`:

```text
  [0] /run/user/1000/nvim.12345.0 | cwd: /home/user/app/backend | herdr: [pane w1:p1, tab w1:t1 (api), workspace w1 (app)] | buffers: [src/main.py, tests/test_api.py] [recommended]
  [1] /run/user/1000/nvim.23456.0 | cwd: /home/user/app/frontend | herdr: [pane w1:p3, tab w1:t2 (web), workspace w1 (app)] | buffers: [src/App.tsx]
  [2] /run/user/1000/nvim.34567.0 | cwd: /home/user/other-repo | herdr: [pane w2:p1, tab w2:t1 (main), workspace w2 (other)] | buffers: [README.md]
```

### Instance Selection & Agent Workflow

Agents orchestrated inside a Herdr workspace should interact with a Neovim
instance in the **same Herdr workspace**, preferring instances in the **same
working directory**:

1. **Explicit socket (`--socket` or `$NVIM`)**: Used immediately when provided
   (for example, when launched from inside Neovim via
   [codecompanion.nvim](https://github.com/olimorris/codecompanion.nvim)).
2. **Single running instance**: Automatically attached when only one Neovim
   socket exists on the host.
3. **Automatic workspace & `cwd` matching**: When multiple instances are
   running, `nvim-editor-mcp` compares the agent's Herdr caller context
   (`$HERDR_PANE_ID`, `$HERDR_TAB_ID`, `$HERDR_WORKSPACE_ID`) and working
   directory against all running instances:
   - Scopes candidates to instances in the **same Herdr workspace** when
     running inside Herdr.
   - Prefers an instance in the **same working directory (`cwd`)** (breaking
     ties using the agent's Herdr **tab**).
   - Falls back to an unambiguous instance in the same Herdr **tab**, and then
     the single instance in the same Herdr **workspace**.
4. **Disambiguation via `list_nvim_instances` and `attach_nvim`**: If multiple
   instances remain ambiguous (e.g., two Neovim panes open in different
   subdirectories of the same Herdr workspace when neither matches the agent's
   exact `cwd`), the tool call returns the full instance listing. The agent
   should:
   - Inspect `list_nvim_instances` (which marks `[attached]` or
     `[recommended]` when a match exists).
   - Select an instance in the **same Herdr workspace** (`$HERDR_WORKSPACE_ID`),
     preferring one in the **same working directory** (or closest project
     directory / tab).
   - Call `attach_nvim(socket="/path/to/socket")` to bind the session.

### Tools

| Tool | Description |
| ------- | ------------- |
| `list_nvim_instances` | List running Neovim instances with socket path, `cwd`, open buffers, Herdr pane/tab/workspace info, and `[attached]` / `[recommended]` markers |
| `attach_nvim` | Connect to a Neovim instance by socket path, or auto-attach to the matching instance in the current working directory / Herdr workspace |
| `detach_nvim` | Detach from the current Neovim instance |
| `open_file` | Open a file at a specific line |
| `set_quickfix` | Populate the quickfix list and open it |
| `get_diagnostics` | Fetch LSP diagnostics for a file or all open buffers |
| `nvim_exec_lua` | Execute arbitrary Lua in Neovim and return the result as JSON |
| `notify` | Show a notification message in Neovim |

### MCP client configuration

```json
{
  "mcpServers": {
    "nvim-editor-mcp": {
      "command": "nvim-editor-mcp"
    }
  }
}
```

## Agent Skills (examples, not installed)

There is no DAP tool, no test tool, no LSP tool. The server exposes eight generic
editor operations, and `nvim_exec_lua` reaches the entire Neovim plugin API -
which means the interesting part of using it from an agent is knowing what is
async, what opens a prompt and hangs the call, and what breaks the human's
editor. Two [Agent Skills](https://agentskills.io) document that, and are kept in
this repo as reference material:

| Skill | Covers |
|---|---|
| [`docs/skills/nvim-bridge`](docs/skills/README.md) | Rules that apply to any plugin over the bridge: attach and orient, JSON-safe return values, `coroutine` + `vim.wait` to make async calls synchronous, avoiding prompts that block the RPC handler, layout save/restore, callback hygiene, error recovery (`EOF` wedge, `v:null`, mixed tables). Ships `scripts/bridge.lua`: `env`, `await`, `cb`, `settle`, `text`, `load`, `ui_inventory`, `buf_dump`, `layout_save`/`layout_restore`, `safe`, `assess`. |
| [`docs/skills/nvim-dap`](docs/skills/nvim-dap/SKILL.md) | A complete per-plugin skill built on the above: drive a live `nvim-dap` session - preflight adapters, set and verify breakpoints, launch with an explicit config, inspect frames/variables, step, capture `event_output` - leaving the session visible and interactive for the human. Ships `scripts/agent_dap.lua`, a synchronous control surface. |

They are **documentation only**: `package.json` declares `pi.extensions` and no
`pi.skills`, so `pi install git:...` does not load them. To use one, copy its
directory into your harness's skill root (`~/.pi/agent/skills/` for Pi, a
`.claude/skills/` or `.agents/skills/` directory elsewhere) and reload. Paths in
the skills are relative to the skill directory, never absolute.

Note before reading `nvim-dap` as gospel: it was written against one specific
plugin stack and records what was observed there. Which adapters happen to be
registered, a double-bound `<leader>dbl`, config values set versus defaulted -
those are examples of facts to re-derive on your own machine, and each skill
includes the detection step (`preflight`, the prompt-scan, `Bridge.env()`) that
produced them. See
[`docs/skills/README.md`](docs/skills/README.md) for provenance, the drift-check
command, and how to refresh the copies.

## Development

### Setup

```sh
uv sync
```

This creates a `.venv` and installs all runtime + dev dependencies.

### Linting & formatting

```sh
uv run ruff check .
uv run ruff format .
```

### Type checking

```sh
uv run ty check
```

### Tests

Python tests:
```sh
uv run pytest
```

Pi extension tests:
```sh
npm test
# or
npm run typecheck && npm test
```

### All checks (CI-style)

```sh
uv run ruff check . && uv run ruff format --check . && uv run ty check && uv run pytest && npm run typecheck && npm test
```

## License

GPL-2.0
