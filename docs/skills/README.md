# Agent skills (examples)

Two Agent Skills that show how to drive Neovim over this bridge, published as
documentation. They are **not** loaded by this package: `package.json` declares
only `pi.extensions`, so installing `nvim-editor-mcp` gives you the MCP server and
the Pi extension, and these directories are reference material you copy into your
own skills location if you want them.

| Skill | What it demonstrates |
|---|---|
| [`nvim-bridge/`](nvim-bridge/SKILL.md) | The rules that apply to any plugin work over `nvim_exec_lua`: instance attach, JSON-safe return values, the coroutine + `vim.wait` async contract, prompt avoidance, layout save/restore, callback hygiene, and `scripts/bridge.lua` - the shared primitives. |
| [`nvim-dap/`](nvim-dap/SKILL.md) | A complete per-plugin skill built on the above: steering live `nvim-dap` sessions, with `scripts/agent_dap.lua` as a synchronous control surface. The worked example for "how to write one of these". |

Both are [Agent Skills](https://agentskills.io) shaped - `SKILL.md` with
frontmatter plus `scripts/` and `references/` - so they work with any harness that
reads that convention (Pi, Claude Code, `.agents/skills/`). Paths inside them are
written relative to the skill directory, never absolute.

## Use them

Copy a skill directory into wherever your harness discovers skills, then reload.
Pi scans a configured user skills directory (`~/.pi/agent/skills/` on this setup)
and a project one, plus the Agent Skills locations `~/.agents/skills/` and
`.agents/skills/`; other runners use their own skill root or `.agents/skills/`.
Pi's docs describe these as "user or project skills directory" without naming a
fixed path, so check yours before assuming one. The helper scripts need a
Neovim with the relevant plugins installed and an attached `nvim-editor-mcp`
session - each `SKILL.md` states what it assumes.

If you want them shipped inside a package instead of copied by hand, add the
directory to `skills/` in your own package and declare `"pi": { "skills":
["./skills"] }`.

## These encode one person's editor - especially `nvim-dap`

`nvim-bridge` is about this server, so most of it transfers. `nvim-dap` does not
describe "an nvim-dap setup"; it describes the stack it was written against
(lazy.nvim, `nvim-dap`, `nvim-dap-view`, `dap-breakpoints.nvim` + `persistent-breakpoints.nvim`
with `auto_load = true`, `mason-nvim-dap` adapters, `which-key` under `<leader>d`,
nvim 0.12.6) and records what was observed there: which adapters happen to be
registered, that `<leader>dbl` is double-bound and telescope wins, that the frame
jump uses Neovim's default `switchbuf`, which config values are set versus
defaulted.

Treat those as worked examples of the *kind* of fact to establish on your own
machine, not as instructions. Each skill carries the detection step that produced
them, which is the reusable part:

- `AgentDAP.preflight(ftype)` - registered adapters, presets, whether the adapter
  binary is on PATH.
- the prompt-scan snippet in `nvim-bridge/SKILL.md` (Rule 3) - find whether an API
  opens a picker before you call it.
- `Bridge.env()` - effective editor state, including which plugin APIs are
  require-able and which skill globals are live.
- `references/portability.md` (Tier 3) - why `require`-ing a helper needs a
  runtimepath change, and why the persistent install is not free.
- read effective config from the module that holds the merged values, not the
  defaults schema (`dap-view.setup.config` vs `dap-view.config.config`).

A claim that stops matching your editor is a bug in your reading of it, not
necessarily in these files. `file:line` citations point at plugin sources under
`stdpath("data")/lazy/...` so you can check them.

## Provenance and refresh

Verbatim copies of the author's live skill directories, made 2026-11-26, kept
byte-identical so drift is checkable rather than assumed. For the maintainer, the
live directories are the ones under the personal skills root, e.g.:

```sh
diff -r ~/.pi/agent/skills/nvim-bridge docs/skills/nvim-bridge
diff -r ~/.pi/agent/skills/nvim-dap docs/skills/nvim-dap
```

To refresh, copy from the live directories again and confirm the diff is empty.
Do not edit these copies in place: the live directory is what actually runs, so
edits here would be silently overwritten on the next refresh - change the source
and re-copy. Both helpers pass `luac -p`, and the
documented snippets were executed against a real Neovim before publication - the
test notes are in the repo history.

## License

These files fall under the repository license (GPL-2.0, see
[`../../LICENSE`](../../LICENSE)). If you reuse the prose under a documentation
license instead, set the Agent Skills `license` frontmatter field per skill and
say so in your README, rather than relying on the surrounding repo default.
