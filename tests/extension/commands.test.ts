import test from "node:test";
import assert from "node:assert";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { NvimState } from "../../extensions/types.ts";
import { handleFollowCommand, handleQuickfixCommand, registerNvimCommands } from "../../extensions/commands.ts";

function createMockContext() {
  const notifications: Array<{ message: string; level: string }> = [];
  let selectAnswer: string | undefined = undefined;

  const ctx: ExtensionCommandContext = {
    hasUI: true,
    ui: {
      notify: (message: string, level: string = "info") => {
        notifications.push({ message, level });
      },
      select: async (_title: string, options: string[]) => {
        return selectAnswer ?? options[0];
      },
      confirm: async () => true,
      input: async () => "",
      setStatus: () => {},
      custom: async () => ({} as any),
    } as any,
  } as any;

  return {
    ctx,
    notifications,
    setSelectAnswer: (ans: string | undefined) => {
      selectAnswer = ans;
    },
  };
}

function createMockState(): NvimState {
  return {
    currentSocket: null,
    recentEdits: [],
    recentFindings: [],
    config: {
      autoFollowEdits: false,
      autoQuickfixOnFailure: false,
      notifyOnTurnEnd: true,
      saveDirtyBuffersBeforeEdit: true,
      injectEditorContext: true,
    },
  };
}

test("handleFollowCommand toggles auto-follow setting", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  assert.strictEqual(state.config.autoFollowEdits, false);

  // Toggle on
  await handleFollowCommand(state, "auto on", ctx);
  assert.strictEqual(state.config.autoFollowEdits, true);
  assert.match(notifications[0].message, /enabled/);

  // Toggle off
  await handleFollowCommand(state, "auto off", ctx);
  assert.strictEqual(state.config.autoFollowEdits, false);
  assert.match(notifications[1].message, /disabled/);

  // Inverted toggle
  await handleFollowCommand(state, "auto", ctx);
  assert.strictEqual(state.config.autoFollowEdits, true);
});

test("handleFollowCommand lists recent edits", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  // Empty list
  await handleFollowCommand(state, "list", ctx);
  assert.match(notifications[0].message, /No recent edits/);

  // Populated list
  state.recentEdits = [
    { path: "src/index.ts", line: 42, toolName: "edit", timestamp: Date.now() },
    { path: "README.md", line: 1, toolName: "write", timestamp: Date.now() },
  ];
  await handleFollowCommand(state, "list", ctx);
  assert.match(notifications[1].message, /src\/index\.ts:42/);
  assert.match(notifications[1].message, /README\.md:1/);
});

test("handleFollowCommand warns when Neovim is not attached", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  state.recentEdits = [{ path: "src/foo.ts", line: 10, toolName: "edit", timestamp: Date.now() }];
  await handleFollowCommand(state, "", ctx);

  assert.strictEqual(notifications.length, 1);
  assert.match(notifications[0].message, /Not attached/);
  assert.strictEqual(notifications[0].level, "warning");
});

test("registerNvimCommands registers nvim, follow, and qf commands", () => {
  const registeredCommands: Record<string, any> = {};
  const mockPi: any = {
    registerCommand: (name: string, def: any) => {
      registeredCommands[name] = def;
    },
  };

  const state = createMockState();
  registerNvimCommands(mockPi, state);

  assert.ok(registeredCommands.nvim, "/nvim command registered");
  assert.ok(registeredCommands.follow, "/follow command registered");
  assert.ok(registeredCommands.qf, "/qf command registered");
  assert.ok(registeredCommands.quickfix, "/quickfix command registered");

  // Autocomplete tests
  const nvimCompletions = registeredCommands.nvim.getArgumentCompletions("qf");
  assert.ok(nvimCompletions?.some((c: any) => c.value === "qf"));

  const qfCompletions = registeredCommands.qf.getArgumentCompletions("li");
  assert.ok(qfCompletions?.some((c: any) => c.value === "list"));
});

test("handleQuickfixCommand toggles auto-quickfix setting", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  assert.strictEqual(state.config.autoQuickfixOnFailure, false);

  // Toggle on
  await handleQuickfixCommand(state, "auto on", ctx);
  assert.strictEqual(state.config.autoQuickfixOnFailure, true);
  assert.match(notifications[0].message, /enabled/);

  // Toggle off
  await handleQuickfixCommand(state, "auto off", ctx);
  assert.strictEqual(state.config.autoQuickfixOnFailure, false);
  assert.match(notifications[1].message, /disabled/);

  // Inverted toggle
  await handleQuickfixCommand(state, "auto", ctx);
  assert.strictEqual(state.config.autoQuickfixOnFailure, true);
});

test("handleQuickfixCommand lists and clears recent findings", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  // Empty list
  await handleQuickfixCommand(state, "list", ctx);
  assert.match(notifications[0].message, /No recent/);

  // Populated list
  state.recentFindings = [
    { path: "src/server.py", line: 45, col: 10, text: "SyntaxError: invalid syntax" },
  ];
  await handleQuickfixCommand(state, "list", ctx);
  assert.match(notifications[1].message, /src\/server\.py:45:10/);

  // Clear
  await handleQuickfixCommand(state, "clear", ctx);
  assert.strictEqual(state.recentFindings.length, 0);
  assert.match(notifications[2].message, /Cleared/);
});

test("handleQuickfixCommand warns when Neovim is not attached", async () => {
  const state = createMockState();
  const { ctx, notifications } = createMockContext();

  state.recentFindings = [{ path: "src/app.ts", line: 1, text: "error" }];
  await handleQuickfixCommand(state, "", ctx);

  assert.strictEqual(notifications.length, 1);
  assert.match(notifications[0].message, /Not attached/);
  assert.strictEqual(notifications[0].level, "warning");
});
