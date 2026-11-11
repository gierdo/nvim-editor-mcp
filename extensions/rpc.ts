import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as net from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiagnosticItem, EditorContext, NvimInstanceInfo, QuickfixItem } from "./types.ts";

const execFileAsync = promisify(execFile);

function normPath(p: string): string {
  if (!p) return "";
  try {
    return path.resolve(p);
  } catch {
    return p;
  }
}

/**
 * Discover running Neovim instance sockets on the filesystem.
 * Checks $XDG_RUNTIME_DIR and /tmp for socket patterns.
 */
export function findNvimSockets(): string[] {
  const candidates: string[] = [];
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;

  const searchPatterns = (baseDir: string) => {
    if (!fs.existsSync(baseDir)) return;
    try {
      const entries = fs.readdirSync(baseDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.name.startsWith("nvim")) continue;
        const full = path.join(baseDir, entry.name);
        try {
          const stat = fs.statSync(full);
          if (stat.isSocket()) {
            candidates.push(full);
          } else if (stat.isDirectory()) {
            // Check subdirectories (e.g. nvim.1234/0 or nvim.1234/nvim.1234.0)
            const subEntries = fs.readdirSync(full, { withFileTypes: true });
            for (const sub of subEntries) {
              const subFull = path.join(full, sub.name);
              try {
                const subStat = fs.statSync(subFull);
                if (subStat.isSocket()) {
                  candidates.push(subFull);
                } else if (subStat.isDirectory()) {
                  const nested = fs.readdirSync(subFull, { withFileTypes: true });
                  for (const n of nested) {
                    const nFull = path.join(subFull, n.name);
                    try {
                      if (fs.statSync(nFull).isSocket()) candidates.push(nFull);
                    } catch {}
                  }
                }
              } catch {}
            }
          }
        } catch {}
      }
    } catch {}
  };

  searchPatterns(runtimeDir);
  const tmpDirs = ["/tmp"];
  if (process.env.TMPDIR && !tmpDirs.includes(process.env.TMPDIR)) {
    tmpDirs.push(process.env.TMPDIR);
  }
  for (const t of tmpDirs) {
    searchPatterns(t);
  }

  const seen = new Set<string>();
  const results: string[] = [];
  for (const c of candidates) {
    try {
      const real = fs.realpathSync(c);
      if (!seen.has(real) && fs.statSync(real).isSocket()) {
        seen.add(real);
        results.push(c);
      }
    } catch {}
  }

  return results.sort();
}

/**
 * Query the Herdr Unix socket for workspace labels, tab labels, and live pane locations.
 */
export async function fetchHerdrSnapshot(): Promise<{
  wsLabels: Record<string, string>;
  tabLabels: Record<string, string>;
  paneLocs: Record<string, [string, string]>;
}> {
  const sockPath = process.env.HERDR_SOCKET_PATH;
  if (!sockPath || !fs.existsSync(sockPath)) {
    return { wsLabels: {}, tabLabels: {}, paneLocs: {} };
  }

  return new Promise((resolve) => {
    let resolved = false;
    const client = net.createConnection({ path: sockPath });
    let buffer = "";

    const finish = (res: {
      wsLabels: Record<string, string>;
      tabLabels: Record<string, string>;
      paneLocs: Record<string, [string, string]>;
    }) => {
      if (!resolved) {
        resolved = true;
        try {
          client.destroy();
        } catch {}
        resolve(res);
      }
    };

    client.setTimeout(250);
    client.on("timeout", () => finish({ wsLabels: {}, tabLabels: {}, paneLocs: {} }));
    client.on("error", () => finish({ wsLabels: {}, tabLabels: {}, paneLocs: {} }));

    client.on("connect", () => {
      const req = JSON.stringify({ id: "pi-nvim:snapshot", method: "session.snapshot", params: {} }) + "\n";
      client.write(req);
    });

    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        const line = buffer.split("\n")[0];
        try {
          const parsed = JSON.parse(line);
          const snap = parsed?.result?.snapshot || {};
          const wsLabels: Record<string, string> = {};
          for (const w of snap.workspaces || []) {
            if (w.workspace_id) wsLabels[w.workspace_id] = w.label || "";
          }
          const tabLabels: Record<string, string> = {};
          for (const t of snap.tabs || []) {
            if (t.tab_id) tabLabels[t.tab_id] = t.label || "";
          }
          const paneLocs: Record<string, [string, string]> = {};
          for (const p of snap.panes || []) {
            if (p.pane_id) paneLocs[p.pane_id] = [String(p.tab_id || ""), String(p.workspace_id || "")];
          }
          finish({ wsLabels, tabLabels, paneLocs });
        } catch {
          finish({ wsLabels: {}, tabLabels: {}, paneLocs: {} });
        }
      }
    });
  });
}

/**
 * Execute Lua code inside Neovim over its RPC server using base64 payload to prevent escaping issues.
 */
export async function execLua<T = unknown>(socket: string, luaCode: string, timeoutMs: number = 3000): Promise<T> {
  const b64 = Buffer.from(luaCode, "utf8").toString("base64");
  const expr = `luaeval('(assert(loadstring(vim.base64.decode("${b64}"))))()')`;

  try {
    const { stdout } = await execFileAsync("nvim", ["--server", socket, "--remote-expr", expr], {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    if (!trimmed) return undefined as T;
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      return trimmed as T;
    }
  } catch (err: any) {
    throw new Error(`Neovim RPC error (${socket}): ${err?.stderr || err?.message || err}`);
  }
}

/**
 * Inspect a Neovim instance by socket path.
 */
export async function inspectInstance(
  socket: string,
  snapshot?: {
    wsLabels: Record<string, string>;
    tabLabels: Record<string, string>;
    paneLocs: Record<string, [string, string]>;
  }
): Promise<NvimInstanceInfo | null> {
  const lua = `
    local bufs = {}
    for _, b in ipairs(vim.api.nvim_list_bufs()) do
      if vim.api.nvim_buf_is_loaded(b) and vim.bo[b].buflisted then
        local name = vim.api.nvim_buf_get_name(b)
        if name ~= "" then
          table.insert(bufs, vim.fn.fnamemodify(name, ":~:."))
        end
      end
    end
    return vim.json.encode({
      cwd = vim.fn.getcwd(),
      buffers = bufs,
      herdr_pane_id = vim.env.HERDR_PANE_ID or "",
      herdr_tab_id = vim.env.HERDR_TAB_ID or "",
      herdr_workspace_id = vim.env.HERDR_WORKSPACE_ID or "",
    })
  `;

  try {
    const data = await execLua<{
      cwd: string;
      buffers: string[];
      herdr_pane_id: string;
      herdr_tab_id: string;
      herdr_workspace_id: string;
    }>(socket, lua, 1000);

    const info: NvimInstanceInfo = {
      socket,
      cwd: data?.cwd || "",
      buffers: data?.buffers || [],
      herdr_pane_id: data?.herdr_pane_id || "",
      herdr_tab_id: data?.herdr_tab_id || "",
      herdr_workspace_id: data?.herdr_workspace_id || "",
    };

    if (snapshot && info.herdr_pane_id) {
      const loc = snapshot.paneLocs[info.herdr_pane_id];
      if (loc) {
        info.herdr_tab_id = loc[0] || info.herdr_tab_id;
        info.herdr_workspace_id = loc[1] || info.herdr_workspace_id;
      }
      info.herdr_tab_label = snapshot.tabLabels[info.herdr_tab_id || ""] || "";
      info.herdr_workspace_label = snapshot.wsLabels[info.herdr_workspace_id || ""] || "";
    }

    return info;
  } catch {
    return null;
  }
}

/**
 * Inspect all discovered Neovim sockets.
 */
export async function inspectNvimInstances(sockets?: string[]): Promise<NvimInstanceInfo[]> {
  const targetSockets = sockets || findNvimSockets();
  if (targetSockets.length === 0) return [];

  const snapshot = await fetchHerdrSnapshot();
  const results = await Promise.all(targetSockets.map((s) => inspectInstance(s, snapshot)));
  return results.filter((i): i is NvimInstanceInfo => i !== null);
}

/**
 * Select the best matching instance based on Herdr workspace, tab, and cwd.
 * Matches logic from connection.py:select_matching_instance.
 */
export function selectMatchingInstance(
  instances: NvimInstanceInfo[],
  agentCwd?: string,
  agentTabId?: string,
  agentWorkspaceId?: string
): NvimInstanceInfo | null {
  if (instances.length === 0) return null;
  if (instances.length === 1) return instances[0];

  const targetCwd = normPath(agentCwd || process.cwd());
  const tabId = agentTabId || process.env.HERDR_TAB_ID || "";
  const wsId = agentWorkspaceId || process.env.HERDR_WORKSPACE_ID || "";

  let candidates = instances;
  if (wsId) {
    const wsMatches = instances.filter((i) => i.herdr_workspace_id === wsId);
    if (wsMatches.length > 0) candidates = wsMatches;
  }

  if (targetCwd) {
    const cwdMatches = candidates.filter((i) => i.cwd && normPath(i.cwd) === targetCwd);
    if (cwdMatches.length === 1) return cwdMatches[0];
    if (cwdMatches.length > 1) {
      if (tabId) {
        const tabCwd = cwdMatches.filter((i) => i.herdr_tab_id === tabId);
        if (tabCwd.length === 1) return tabCwd[0];
      }
      return null;
    }
  }

  if (tabId) {
    const tabMatches = candidates.filter((i) => i.herdr_tab_id === tabId);
    if (tabMatches.length === 1) return tabMatches[0];
    if (tabMatches.length > 1) return null;
  }

  if (wsId && candidates.length === 1 && candidates[0].herdr_workspace_id === wsId) {
    return candidates[0];
  }

  return null;
}

/**
 * Get active editor context (focused buffer, cursor line/col, filetype, modified status, open buffers).
 */
export async function getEditorContext(socket: string): Promise<EditorContext | null> {
  const lua = `
    local bufs = {}
    for _, b in ipairs(vim.api.nvim_list_bufs()) do
      if vim.api.nvim_buf_is_loaded(b) and vim.bo[b].buflisted then
        local name = vim.api.nvim_buf_get_name(b)
        if name ~= "" then
          table.insert(bufs, vim.fn.fnamemodify(name, ":~:."))
        end
      end
    end
    local cur_buf = vim.api.nvim_get_current_buf()
    local cursor = vim.api.nvim_win_get_cursor(0)
    return vim.json.encode({
      active_file = vim.api.nvim_buf_get_name(cur_buf),
      cursor = { cursor[1], cursor[2] },
      total_lines = vim.api.nvim_buf_line_count(cur_buf),
      modified = vim.bo[cur_buf].modified,
      filetype = vim.bo[cur_buf].filetype,
      open_buffers = bufs,
      cwd = vim.fn.getcwd(),
    })
  `;

  try {
    return await execLua<EditorContext>(socket, lua, 1000);
  } catch {
    return null;
  }
}

/**
 * Open a file in Neovim at a specific line.
 */
export async function openFile(socket: string, filePath: string, line: number = 1): Promise<void> {
  const lua = `
    local path = vim.fn.fnameescape(${JSON.stringify(filePath)})
    local line = ${Math.max(1, Math.floor(line))}
    vim.cmd("edit +" .. line .. " " .. path)
    return true
  `;
  await execLua(socket, lua);
}

/**
 * Populate Neovim's quickfix list and open it (:copen).
 */
export async function setQuickfix(socket: string, items: QuickfixItem[], title: string = "Findings"): Promise<void> {
  const b64 = Buffer.from(
    JSON.stringify(
      items.map((i) => ({
        filename: i.path,
        lnum: i.line,
        col: i.col || 1,
        text: i.text,
      }))
    ),
    "utf8"
  ).toString("base64");

  const lua = `
    local items = vim.json.decode(vim.base64.decode("${b64}"))
    vim.fn.setqflist({}, ' ', { title = ${JSON.stringify(title)}, items = items })
    vim.cmd("copen")
    return true
  `;
  await execLua(socket, lua);
}

/**
 * Query LSP diagnostics from Neovim.
 */
export async function getDiagnostics(
  socket: string,
  filterPath?: string,
  minSeverity: 1 | 2 | 3 | 4 = 2
): Promise<DiagnosticItem[]> {
  const lua = `
    local diags = vim.diagnostic.get(nil, { severity = { min = ${minSeverity} } })
    local results = {}
    local filter = ${JSON.stringify(filterPath || "")}
    for _, d in ipairs(diags) do
      local name = vim.api.nvim_buf_get_name(d.bufnr)
      if filter == "" or name == filter then
        table.insert(results, {
          path = name,
          line = d.lnum + 1,
          col = d.col + 1,
          severity = d.severity,
          message = d.message,
          source = d.source or "",
        })
      end
    end
    return vim.json.encode(results)
  `;
  const res = await execLua<DiagnosticItem[]>(socket, lua);
  return Array.isArray(res) ? res : [];
}

/**
 * Send a notification to Neovim (vim.notify).
 */
export async function notifyNvim(
  socket: string,
  message: string,
  level: "info" | "warn" | "error" = "info"
): Promise<void> {
  const levelNum = { info: 2, warn: 3, error: 4 }[level];
  const lua = `
    vim.notify(${JSON.stringify(message)}, ${levelNum}, { title = "Pi Agent" })
    return true
  `;
  try {
    await execLua(socket, lua, 1000);
  } catch {}
}

/**
 * Save all modified buffers in Neovim (:wall).
 */
export async function saveAll(socket: string): Promise<void> {
  const lua = `
    vim.cmd("silent! wall")
    return true
  `;
  try {
    await execLua(socket, lua, 1000);
  } catch {}
}

/**
 * Check if a specific file buffer is modified in Neovim.
 */
export async function isBufferModified(socket: string, filePath: string): Promise<boolean> {
  const target = normPath(filePath);
  const lua = `
    local target = ${JSON.stringify(target)}
    for _, b in ipairs(vim.api.nvim_list_bufs()) do
      if vim.api.nvim_buf_is_loaded(b) and vim.bo[b].modified then
        local name = vim.api.nvim_buf_get_name(b)
        if name ~= "" and vim.fn.fnamemodify(name, ":p") == target then
          return true
        end
      end
    end
    return false
  `;
  try {
    const res = await execLua<boolean>(socket, lua, 1000);
    return Boolean(res);
  } catch {
    return false;
  }
}
