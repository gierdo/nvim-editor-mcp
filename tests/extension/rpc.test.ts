import test from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import {
  execLua,
  getDiagnostics,
  getEditorContext,
  isBufferModified,
  notifyNvim,
  openFile,
  selectMatchingInstance,
  setQuickfix,
} from "../../extensions/rpc.ts";
import type { NvimInstanceInfo } from "../../extensions/types.ts";

test("selectMatchingInstance selects single candidate", () => {
  const inst: NvimInstanceInfo = { socket: "/tmp/nvim.1.0", cwd: "/home/user/app", buffers: [] };
  assert.strictEqual(selectMatchingInstance([inst]), inst);
});

test("selectMatchingInstance filters by Herdr workspace", () => {
  const inst1: NvimInstanceInfo = {
    socket: "/tmp/nvim.1.0",
    cwd: "/home/user/app",
    buffers: [],
    herdr_workspace_id: "ws1",
  };
  const inst2: NvimInstanceInfo = {
    socket: "/tmp/nvim.2.0",
    cwd: "/home/user/app",
    buffers: [],
    herdr_workspace_id: "ws2",
  };
  const matched = selectMatchingInstance([inst1, inst2], "/home/user/app", undefined, "ws2");
  assert.strictEqual(matched?.socket, "/tmp/nvim.2.0");
});

test("selectMatchingInstance matches matching cwd and breaks tie with tab", () => {
  const inst1: NvimInstanceInfo = {
    socket: "/tmp/nvim.1.0",
    cwd: "/home/user/app",
    buffers: [],
    herdr_workspace_id: "ws1",
    herdr_tab_id: "tab1",
  };
  const inst2: NvimInstanceInfo = {
    socket: "/tmp/nvim.2.0",
    cwd: "/home/user/app",
    buffers: [],
    herdr_workspace_id: "ws1",
    herdr_tab_id: "tab2",
  };
  const matched = selectMatchingInstance([inst1, inst2], "/home/user/app", "tab2", "ws1");
  assert.strictEqual(matched?.socket, "/tmp/nvim.2.0");
});

test("Live Neovim RPC operations", async () => {
  const testSock = path.join(os.tmpdir(), `pi_test_nvim_${Date.now()}_${process.pid}.sock`);
  if (fs.existsSync(testSock)) fs.unlinkSync(testSock);

  const nvimProc = spawn("nvim", ["--headless", "--listen", testSock], {
    stdio: "ignore",
  });

  // Give Neovim a moment to bind the socket
  for (let i = 0; i < 20; i++) {
    if (fs.existsSync(testSock)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(fs.existsSync(testSock), "Neovim socket was created");

  try {
    // 1. execLua
    const evalResult = await execLua<number>(testSock, "return 40 + 2");
    assert.strictEqual(evalResult, 42);

    // 2. getEditorContext
    const context = await getEditorContext(testSock);
    assert.ok(context, "Context should be returned");
    assert.strictEqual(context.modified, false);
    assert.ok(Array.isArray(context.cursor));

    // 3. openFile
    await openFile(testSock, "README.md", 5);
    const updatedCtx = await getEditorContext(testSock);
    assert.ok(updatedCtx?.active_file.endsWith("README.md"));
    assert.strictEqual(updatedCtx?.cursor[0], 5);

    // 4. isBufferModified
    const modBefore = await isBufferModified(testSock, "README.md");
    assert.strictEqual(modBefore, false);
    // Mark modified via lua
    await execLua(testSock, "vim.bo.modified = true");
    const modAfter = await isBufferModified(testSock, "README.md");
    assert.strictEqual(modAfter, true);
    // Reset modified
    await execLua(testSock, "vim.bo.modified = false");

    // 5. setQuickfix
    await setQuickfix(
      testSock,
      [
        { path: "README.md", line: 10, col: 2, text: "Sample finding 1" },
        { path: "README.md", line: 20, col: 4, text: "Sample finding 2" },
      ],
      "Test Quickfix"
    );
    const qfCount = await execLua<number>(testSock, "return #vim.fn.getqflist()");
    assert.strictEqual(qfCount, 2);

    // 6. notifyNvim
    await notifyNvim(testSock, "Test notification from Pi", "info");

    // 7. getDiagnostics
    const diags = await getDiagnostics(testSock);
    assert.ok(Array.isArray(diags));
  } finally {
    nvimProc.kill("SIGKILL");
    if (fs.existsSync(testSock)) {
      try {
        fs.unlinkSync(testSock);
      } catch {}
    }
  }
});
