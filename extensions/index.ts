import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { NvimExtensionConfig } from "./types.ts";
import {
  findNvimSockets,
  getEditorContext,
  inspectNvimInstances,
  notifyNvim,
  selectMatchingInstance,
} from "./rpc.ts";
import {
  handleBashFailureSync,
  handleDirtyBufferGuard,
  handleEditAutoFollow,
  recordEditLocation,
  recordErrorFindings,
} from "./reactive.ts";
import { registerNvimCommands, type NvimState } from "./commands.ts";
import { registerNvimToolRenderers } from "./renderers.ts";

/**
 * Resolve the command and args to launch the nvim-editor-mcp Python server.
 */
function resolveMcpCommand(): { command: string; args: string[] } {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(currentDir, "..");
  const venvBin = path.join(projectRoot, ".venv", "bin", "nvim-editor-mcp");

  if (fs.existsSync(venvBin)) {
    return { command: venvBin, args: [] };
  }

  // Fallback to global PATH
  return {
    command: "nvim-editor-mcp",
    args: [],
  };
}

export default function nvimExtension(pi: ExtensionAPI): void {
  const config: NvimExtensionConfig = {
    autoFollowEdits: false, // Disabled by default; triggered via /follow slash command
    autoQuickfixOnFailure: false, // Disabled by default; triggered via /qf slash command
    notifyOnTurnEnd: true,
    saveDirtyBuffersBeforeEdit: true,
    injectEditorContext: true,
  };

  const state: NvimState = {
    currentSocket: process.env.NVIM || null,
    recentEdits: [],
    recentFindings: [],
    config,
  };

  // 1. Register the MCP server
  const mcpTarget = resolveMcpCommand();
  pi.registerMcpServer("nvim-editor-mcp", {
    command: mcpTarget.command,
    args: mcpTarget.args,
    exposure: "direct",
    description: "Neovim editor RPC actions (open file, diagnostics, quickfix, Lua execution, notifications)",
  });

  // Helper to update status bar widget
  const updateStatusBar = (ctx?: ExtensionContext) => {
    if (!ctx?.hasUI) return;
    if (state.currentSocket) {
      const short = path.basename(state.currentSocket);
      ctx.ui.setStatus("nvim", `● nvim (${short})`);
    } else {
      ctx.ui.setStatus("nvim", `○ nvim`);
    }
  };

  // 2. Resolve matching Neovim instance on session start
  pi.on("session_start", async (_event, ctx) => {
    if (!state.currentSocket) {
      const instances = await inspectNvimInstances();
      const matched = selectMatchingInstance(instances);
      if (matched) {
        state.currentSocket = matched.socket;
      }
    }
    updateStatusBar(ctx);
  });

  // 3. Proactive editor context injection
  pi.on("before_agent_start", async (event, ctx) => {
    // If not connected yet, try auto-connecting
    if (!state.currentSocket) {
      const sockets = findNvimSockets();
      if (sockets.length === 1) {
        state.currentSocket = sockets[0];
      } else if (sockets.length > 1) {
        const instances = await inspectNvimInstances(sockets);
        const matched = selectMatchingInstance(instances);
        if (matched) state.currentSocket = matched.socket;
      }
      updateStatusBar(ctx);
    }

    if (!config.injectEditorContext || !state.currentSocket) {
      return;
    }

    const editor = await getEditorContext(state.currentSocket);
    if (!editor) return;

    const activeName = editor.active_file ? path.relative(process.cwd(), editor.active_file) : "[No Name]";
    const [line, col] = editor.cursor;

    let bufList = editor.open_buffers.slice(0, 8).join(", ");
    if (editor.open_buffers.length > 8) {
      bufList += ` (+${editor.open_buffers.length - 8} more)`;
    }

    const contextXml = [
      "<active_editor_context>",
      `  Active File: ${activeName} (line ${line}, col ${col}, total lines: ${editor.total_lines})`,
      `  Filetype: ${editor.filetype || "plain"}, Modified in editor: ${editor.modified ? "yes" : "no"}`,
      `  Open Buffers: [${bufList}]`,
      "</active_editor_context>",
    ].join("\n");

    if (event.systemPromptOptions?.sections) {
      event.systemPromptOptions.sections.active_editor_context = contextXml;
    }

    return;
  });

  // 4. Dirty buffer guard before edit/write
  pi.on("tool_call", async (event) => {
    if (!state.currentSocket || !config.saveDirtyBuffersBeforeEdit) return;
    if (event.toolName === "edit" || event.toolName === "write") {
      await handleDirtyBufferGuard(state.currentSocket, event.input);
    }
  });

  // 5. Reactive tool result hooks:
  //    - Record edit history
  //    - Auto-follow on edit (only if explicitly enabled in config)
  //    - Quickfix sync on bash test/compiler failure
  pi.on("tool_result", async (event, ctx) => {
    // Record edit history on successful edit/write
    if (event.toolName === "edit" || event.toolName === "write") {
      if (!event.isError) {
        recordEditLocation(state, event.toolName, event.input);
        if (state.config.autoFollowEdits && state.currentSocket) {
          await handleEditAutoFollow(state.currentSocket, event.toolName, event.input);
          updateStatusBar(ctx);
        }
      }
    }

    // Record error findings on bash failures
    if (event.toolName === "bash") {
      const content = event.content?.[0];
      const text = content && "text" in content ? String(content.text) : "";
      const exitCode = (event as any).details?.exitCode;
      if (text && (event.isError || (typeof exitCode === "number" && exitCode !== 0))) {
        recordErrorFindings(state, text);
        if (state.config.autoQuickfixOnFailure && state.currentSocket) {
          await handleBashFailureSync(state.currentSocket, text);
        }
      }
    }
  });

  // 6. Turn completion notification
  pi.on("agent_end", async () => {
    if (config.notifyOnTurnEnd && state.currentSocket) {
      await notifyNvim(state.currentSocket, "Pi Agent finished turn: ready for review", "info");
    }
  });

  // 7. Register slash commands
  registerNvimCommands(pi, state, (newSocket) => {
    state.currentSocket = newSocket;
  });

  // 8. Register tool renderers
  registerNvimToolRenderers(pi);
}
