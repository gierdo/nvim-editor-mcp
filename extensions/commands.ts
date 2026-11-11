import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { NvimState } from "./types.ts";
import {
  execLua,
  getDiagnostics,
  getEditorContext,
  inspectNvimInstances,
  notifyNvim,
  openFile,
  selectMatchingInstance,
  setQuickfix,
} from "./rpc.ts";

export type { NvimState } from "./types.ts";

/**
 * Handle /follow or /nvim follow command execution.
 */
export async function handleFollowCommand(
  state: NvimState,
  args: string,
  ctx: ExtensionCommandContext
): Promise<void> {
  const trimmed = args.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  const action = parts[0]?.toLowerCase() || "";

  // 1. Toggle or set auto-following: "auto"
  if (action === "auto") {
    const sub = parts[1]?.toLowerCase();
    if (sub === "on") {
      state.config.autoFollowEdits = true;
    } else if (sub === "off") {
      state.config.autoFollowEdits = false;
    } else {
      state.config.autoFollowEdits = !state.config.autoFollowEdits;
    }
    ctx.ui.notify(
      `Auto-follow edits is now ${state.config.autoFollowEdits ? "enabled" : "disabled"}.`,
      "info"
    );
    return;
  }

  // 2. View history: "list"
  if (action === "list") {
    if (state.recentEdits.length === 0) {
      ctx.ui.notify("No recent edits recorded yet in this session.", "info");
      return;
    }
    const lines = state.recentEdits.map(
      (e, i) => `${i + 1}. ${e.path}:${e.line} (${e.toolName})`
    );
    ctx.ui.notify(`Recent edits (${state.recentEdits.length}):\n${lines.join("\n")}`, "info");
    return;
  }

  // Opening an edit requires an attached Neovim instance
  if (!state.currentSocket) {
    ctx.ui.notify("Neovim: Not attached. Run `/nvim select` first.", "warning");
    return;
  }

  if (state.recentEdits.length === 0) {
    ctx.ui.notify("No recent edits recorded yet in this session.", "info");
    return;
  }

  // 3. Interactive selection: "select"
  if (action === "select") {
    const options = state.recentEdits.map(
      (e, i) => `[${i + 1}] ${e.path}:${e.line} (${e.toolName})`
    );
    const chosen = await ctx.ui.select("Select edit to open in Neovim:", options);
    if (chosen !== undefined) {
      const match = chosen.match(/^\[(\d+)\]/);
      const chosenIdx = match ? parseInt(match[1], 10) - 1 : -1;
      const target = state.recentEdits[chosenIdx];
      if (target) {
        try {
          await openFile(state.currentSocket, target.path, target.line);
          ctx.ui.notify(`Opened ${target.path}:${target.line} in Neovim`, "info");
        } catch (err: any) {
          ctx.ui.notify(`Failed to open in Neovim: ${err.message}`, "error");
        }
      }
    }
    return;
  }

  // 4. Number index: e.g. "/follow 2"
  const numIdx = parseInt(action, 10);
  if (!isNaN(numIdx) && numIdx >= 1 && numIdx <= state.recentEdits.length) {
    const target = state.recentEdits[numIdx - 1];
    try {
      await openFile(state.currentSocket, target.path, target.line);
      ctx.ui.notify(`Followed edit [${numIdx}]: opened ${target.path}:${target.line} in Neovim`, "info");
    } catch (err: any) {
      ctx.ui.notify(`Failed to open in Neovim: ${err.message}`, "error");
    }
    return;
  }

  // 5. Match by file path: e.g. "/follow reactive"
  if (action) {
    const match = state.recentEdits.find((e) => e.path.toLowerCase().includes(action.toLowerCase()));
    if (match) {
      try {
        await openFile(state.currentSocket, match.path, match.line);
        ctx.ui.notify(`Followed edit: opened ${match.path}:${match.line} in Neovim`, "info");
      } catch (err: any) {
        ctx.ui.notify(`Failed to open in Neovim: ${err.message}`, "error");
      }
      return;
    }
  }

  // 6. Default (no args): follow the most recent edit
  const latest = state.recentEdits[0];
  try {
    await openFile(state.currentSocket, latest.path, latest.line);
    if (state.recentEdits.length > 1) {
      ctx.ui.notify(
        `Followed latest edit: opened ${latest.path}:${latest.line} in Neovim (${state.recentEdits.length} recent edits. Run /follow select or /follow list)`,
        "info"
      );
    } else {
      ctx.ui.notify(`Followed edit: opened ${latest.path}:${latest.line} in Neovim`, "info");
    }
  } catch (err: any) {
    ctx.ui.notify(`Failed to open in Neovim: ${err.message}`, "error");
  }
}

/**
 * Handle /qf, /quickfix, or /nvim qf command execution.
 */
export async function handleQuickfixCommand(
  state: NvimState,
  args: string,
  ctx: ExtensionCommandContext
): Promise<void> {
  const trimmed = args.trim();
  const parts = trimmed ? trimmed.split(/\s+/) : [];
  const action = parts[0]?.toLowerCase() || "";

  // 1. Toggle or set auto-quickfix: "auto"
  if (action === "auto") {
    const sub = parts[1]?.toLowerCase();
    if (sub === "on") {
      state.config.autoQuickfixOnFailure = true;
    } else if (sub === "off") {
      state.config.autoQuickfixOnFailure = false;
    } else {
      state.config.autoQuickfixOnFailure = !state.config.autoQuickfixOnFailure;
    }
    ctx.ui.notify(
      `Auto-sync quickfix on failure is now ${state.config.autoQuickfixOnFailure ? "enabled" : "disabled"}.`,
      "info"
    );
    return;
  }

  // 2. View findings list in Pi: "list"
  if (action === "list") {
    if (state.recentFindings.length === 0) {
      ctx.ui.notify("No recent test or build errors recorded.", "info");
      return;
    }
    const lines = state.recentFindings.slice(0, 15).map(
      (item, i) => `${i + 1}. ${item.path}:${item.line}${item.col ? `:${item.col}` : ""} - ${item.text}`
    );
    const suffix = state.recentFindings.length > 15 ? `\n... and ${state.recentFindings.length - 15} more` : "";
    ctx.ui.notify(`Recent findings (${state.recentFindings.length}):\n${lines.join("\n")}${suffix}`, "info");
    return;
  }

  // 3. Clear findings: "clear"
  if (action === "clear") {
    state.recentFindings = [];
    ctx.ui.notify("Cleared recent test and build findings.", "info");
    return;
  }

  // Pushing to Neovim requires an attached instance
  if (!state.currentSocket) {
    ctx.ui.notify("Neovim: Not attached. Run `/nvim select` first.", "warning");
    return;
  }

  if (state.recentFindings.length === 0) {
    ctx.ui.notify("No recent test or build errors recorded to sync.", "info");
    return;
  }

  try {
    await setQuickfix(
      state.currentSocket,
      state.recentFindings,
      `Pi Command Findings (${state.recentFindings.length})`
    );
    ctx.ui.notify(
      `Loaded ${state.recentFindings.length} findings into Neovim quickfix list (:copen).`,
      "info"
    );
  } catch (err: any) {
    ctx.ui.notify(`Failed to set quickfix in Neovim: ${err.message}`, "error");
  }
}

export function registerNvimCommands(
  pi: ExtensionAPI,
  state: NvimState,
  onSocketChanged?: (socket: string | null) => void
): void {
  // Main /nvim command
  pi.registerCommand("nvim", {
    description: "Manage Neovim editor connection and inspect editor state",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const subcommands = [
        { value: "status", label: "status - Show current connection, active buffer, and edit state" },
        { value: "follow", label: "follow [select|list|auto] - Follow recent edits in Neovim" },
        { value: "autofollow", label: "autofollow [on|off] - Toggle auto-following on edit" },
        { value: "qf", label: "qf [list|clear|auto] - Sync test/build errors to Neovim quickfix" },
        { value: "autoqf", label: "autoqf [on|off] - Toggle automatic quickfix sync on failure" },
        { value: "select", label: "select - Interactively pick Neovim instance" },
        { value: "attach", label: "attach [socket] - Connect to a Neovim instance" },
        { value: "detach", label: "detach - Disconnect from current instance" },
        { value: "open", label: "open <path> [line] - Open a file in Neovim" },
        { value: "diags", label: "diags [path] - Fetch LSP diagnostics" },
        { value: "lua", label: "lua <expression> - Evaluate Lua expression" },
      ];
      const filtered = subcommands.filter((c) => c.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const parts = args.trim().split(/\s+/);
      const sub = parts[0]?.toLowerCase() || "status";

      if (sub === "status") {
        if (!state.currentSocket) {
          ctx.ui.notify("Neovim: Not attached to any instance. Run `/nvim select` to connect.", "info");
          return;
        }
        const editor = await getEditorContext(state.currentSocket);
        if (!editor) {
          ctx.ui.notify(`Neovim (${state.currentSocket}): Failed to reach instance (stale socket).`, "warning");
          return;
        }
        const file = editor.active_file || "[No Name]";
        const [line, col] = editor.cursor;
        const autoFollowStatus = state.config.autoFollowEdits
          ? "enabled"
          : "disabled (use /follow to trigger)";
        const autoQfStatus = state.config.autoQuickfixOnFailure
          ? "enabled"
          : "disabled (use /qf to trigger)";
        const msg = [
          `Socket: ${state.currentSocket}`,
          `Active File: ${file} (line ${line}, col ${col})`,
          `Modified: ${editor.modified ? "yes" : "no"}`,
          `Auto-Follow: ${autoFollowStatus}`,
          `Auto-Quickfix: ${autoQfStatus}`,
          `Recent Edits: ${state.recentEdits.length} recorded`,
          `Recent Findings: ${state.recentFindings.length} recorded`,
          `Open Buffers (${editor.open_buffers.length}): ${editor.open_buffers.slice(0, 5).join(", ")}`,
        ].join("\n");
        ctx.ui.notify(msg, "info");
        return;
      }

      if (sub === "follow") {
        await handleFollowCommand(state, parts.slice(1).join(" "), ctx);
        return;
      }

      if (sub === "autofollow") {
        await handleFollowCommand(state, `auto ${parts.slice(1).join(" ")}`, ctx);
        return;
      }

      if (sub === "qf" || sub === "quickfix") {
        await handleQuickfixCommand(state, parts.slice(1).join(" "), ctx);
        return;
      }

      if (sub === "autoqf") {
        await handleQuickfixCommand(state, `auto ${parts.slice(1).join(" ")}`, ctx);
        return;
      }

      if (sub === "select" || sub === "attach") {
        const directSocket = parts[1];
        if (directSocket) {
          state.currentSocket = directSocket;
          onSocketChanged?.(directSocket);
          await notifyNvim(directSocket, "Attached to Pi Agent");
          ctx.ui.notify(`Attached to Neovim at ${directSocket}`, "info");
          return;
        }

        const instances = await inspectNvimInstances();
        if (instances.length === 0) {
          ctx.ui.notify("No running Neovim instances found.", "warning");
          return;
        }

        const recommended = selectMatchingInstance(instances);
        const options = instances.map((inst, i) => {
          let label = `[${i}] ${inst.socket}`;
          if (inst.cwd) label += ` | cwd: ${inst.cwd}`;
          if (inst.herdr_pane_id) {
            const ws = inst.herdr_workspace_label || inst.herdr_workspace_id;
            const tab = inst.herdr_tab_label || inst.herdr_tab_id;
            label += ` | herdr: [ws: ${ws}, tab: ${tab}]`;
          }
          if (inst.socket === state.currentSocket) label += " (attached)";
          else if (recommended && inst.socket === recommended.socket) label += " (recommended)";
          return label;
        });

        const chosen = await ctx.ui.select("Select Neovim instance to attach:", options);
        if (chosen !== undefined) {
          const match = chosen.match(/^\[(\d+)\]/);
          const chosenIdx = match ? parseInt(match[1], 10) : -1;
          const target = instances[chosenIdx];
          if (target) {
            state.currentSocket = target.socket;
            onSocketChanged?.(target.socket);
            await notifyNvim(target.socket, "Attached to Pi Agent");
            ctx.ui.notify(`Attached to Neovim at ${target.socket}`, "info");
          }
        }
        return;
      }

      if (sub === "detach") {
        const prev = state.currentSocket;
        state.currentSocket = null;
        onSocketChanged?.(null);
        if (prev) {
          await notifyNvim(prev, "Detached from Pi Agent");
        }
        ctx.ui.notify("Detached from Neovim.", "info");
        return;
      }

      if (sub === "open") {
        if (!state.currentSocket) {
          ctx.ui.notify("Neovim: Not attached. Run `/nvim select` first.", "warning");
          return;
        }
        const filePath = parts[1];
        const line = parseInt(parts[2] || "1", 10);
        if (!filePath) {
          ctx.ui.notify("Usage: /nvim open <path> [line]", "warning");
          return;
        }
        try {
          await openFile(state.currentSocket, filePath, line);
          ctx.ui.notify(`Opened ${filePath}:${line} in Neovim`, "info");
        } catch (err: any) {
          ctx.ui.notify(`Failed to open file: ${err.message}`, "error");
        }
        return;
      }

      if (sub === "diags") {
        if (!state.currentSocket) {
          ctx.ui.notify("Neovim: Not attached. Run `/nvim select` first.", "warning");
          return;
        }
        const filterPath = parts[1];
        try {
          const diags = await getDiagnostics(state.currentSocket, filterPath, 1);
          if (diags.length === 0) {
            ctx.ui.notify("No diagnostics found in Neovim.", "info");
            return;
          }
          const errors = diags.filter((d) => d.severity === 1).length;
          const warns = diags.filter((d) => d.severity === 2).length;
          ctx.ui.notify(`Found ${diags.length} diagnostics (${errors} errors, ${warns} warnings).`, "info");
        } catch (err: any) {
          ctx.ui.notify(`Failed to fetch diagnostics: ${err.message}`, "error");
        }
        return;
      }

      if (sub === "lua") {
        if (!state.currentSocket) {
          ctx.ui.notify("Neovim: Not attached. Run `/nvim select` first.", "warning");
          return;
        }
        const expr = parts.slice(1).join(" ");
        if (!expr) {
          ctx.ui.notify("Usage: /nvim lua <expression>", "warning");
          return;
        }
        try {
          const res = await execLua(state.currentSocket, `return vim.json.encode(${expr})`);
          ctx.ui.notify(typeof res === "string" ? res : JSON.stringify(res, null, 2), "info");
        } catch (err: any) {
          ctx.ui.notify(`Lua error: ${err.message}`, "error");
        }
        return;
      }

      ctx.ui.notify(
        `Unknown subcommand: ${sub}. Available: status, follow, autofollow, qf, autoqf, select, attach, detach, open, diags, lua`,
        "warning"
      );
    },
  });

  // Dedicated /follow slash command
  pi.registerCommand("follow", {
    description: "Follow recent file edits made by Pi in Neovim",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const options = [
        { value: "select", label: "select - Interactively pick an edited file to open" },
        { value: "list", label: "list - Show list of recent edits" },
        { value: "auto", label: "auto [on|off] - Toggle automatic following on edit" },
      ];
      const filtered = options.filter((o) => o.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await handleFollowCommand(state, args, ctx);
    },
  });

  // Dedicated /qf and /quickfix slash command
  const qfDef = {
    description: "Sync recent test/build errors into Neovim quickfix list (:copen)",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const options = [
        { value: "list", label: "list - Show recent test/build errors in Pi" },
        { value: "clear", label: "clear - Clear recorded test/build errors" },
        { value: "auto", label: "auto [on|off] - Toggle automatic quickfix sync on failure" },
      ];
      const filtered = options.filter((o) => o.value.startsWith(prefix));
      return filtered.length > 0 ? filtered : null;
    },
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await handleQuickfixCommand(state, args, ctx);
    },
  };

  pi.registerCommand("qf", qfDef);
  pi.registerCommand("quickfix", qfDef);
}
