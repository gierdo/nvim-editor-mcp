import * as fs from "node:fs";
import * as path from "node:path";
import type { EditLocation, QuickfixItem } from "./types.ts";
import { isBufferModified, openFile, saveAll, setQuickfix } from "./rpc.ts";

/**
 * Parse compiler and test error outputs into quickfix items.
 * Handles Python, TypeScript/JavaScript, Rust, Go, and standard GNU error formats.
 */
export function parseErrorLocations(output: string): QuickfixItem[] {
  if (!output || typeof output !== "string") return [];
  const items: QuickfixItem[] = [];
  const lines = output.split("\n");

  // Patterns to match:
  // 1. Python traceback: File "...", line 123, in foo
  const pyTraceback = /^\s*File\s+["']([^"']+)["'],\s+line\s+(\d+)(?:,\s+in\s+(.+))?/i;
  // 2. Pytest failure line: FAILED tests/test_foo.py::test_bar - AssertionError: ...
  const pytestFailure = /^FAILED\s+([^:]+)::([^\s-]+)(?:\s+-\s+(.+))?/i;
  // 3. TypeScript/C-style: path/to/file.ts(12,34): error TS1234: message
  const tsStyle = /^([^\s()]+)\((\d+),(\d+)\):\s*(?:error|warning)?\s*(.*)$/i;
  // 4. GNU / Rust / GCC style: path/to/file.rs:12:34: error: message OR --> path/to/file.rs:12:34
  const gnuStyle = /^(?:-->\s*)?([a-zA-Z0-9_./\\-]+):(\d+):(\d+)?(?::\s*(.*))?$/;
  // 5. Simpler path:line: message
  const simpleStyle = /^([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]+):(\d+):\s*(.*)$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const mPy = line.match(pyTraceback);
    if (mPy) {
      const nextLine = lines[i + 1]?.trim() || "";
      items.push({
        path: mPy[1],
        line: parseInt(mPy[2], 10),
        text: mPy[3] ? `in ${mPy[3]}: ${nextLine}` : nextLine || "Traceback",
      });
      continue;
    }

    const mPytest = line.match(pytestFailure);
    if (mPytest) {
      items.push({
        path: mPytest[1],
        line: 1,
        text: `FAILED ${mPytest[2]}${mPytest[3] ? ": " + mPytest[3] : ""}`,
      });
      continue;
    }

    const mTs = line.match(tsStyle);
    if (mTs) {
      items.push({
        path: mTs[1],
        line: parseInt(mTs[2], 10),
        col: parseInt(mTs[3], 10),
        text: mTs[4] || "TypeScript diagnostic",
      });
      continue;
    }

    const mGnu = line.match(gnuStyle);
    if (mGnu && !line.startsWith("http://") && !line.startsWith("https://")) {
      const p = mGnu[1];
      // Skip if looks like a timestamp or url
      if (!p.includes(":") && (p.includes("/") || p.includes("."))) {
        items.push({
          path: p,
          line: parseInt(mGnu[2], 10),
          col: mGnu[3] ? parseInt(mGnu[3], 10) : 1,
          text: mGnu[4]?.trim() || "Error location",
        });
        continue;
      }
    }

    const mSimple = line.match(simpleStyle);
    if (mSimple && (mSimple[1].includes("/") || mSimple[1].includes("."))) {
      items.push({
        path: mSimple[1],
        line: parseInt(mSimple[2], 10),
        text: mSimple[3]?.trim() || "Error location",
      });
    }
  }

  // Deduplicate identical items
  const seen = new Set<string>();
  const unique: QuickfixItem[] = [];
  for (const item of items) {
    const key = `${item.path}:${item.line}:${item.col || 1}:${item.text}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }

  // Cap quickfix items to 100 max to prevent flooding
  return unique.slice(0, 100);
}

/**
 * Locate the 1-based line number in a file where an edit was applied.
 */
export function findEditLineNumber(
  filePath: string,
  edits?: Array<{ oldText?: string; newText?: string }>
): number {
  if (!edits || edits.length === 0) return 1;
  try {
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(absPath)) return 1;
    const content = fs.readFileSync(absPath, "utf-8");
    const targetText = edits[0]?.newText?.trim() || edits[0]?.oldText?.trim();
    if (!targetText) return 1;

    const linesOfTarget = targetText
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const searchLine = linesOfTarget.find((l) => l.length >= 4) || linesOfTarget[0];
    if (!searchLine) return 1;

    const fileLines = content.split("\n");
    for (let i = 0; i < fileLines.length; i++) {
      if (fileLines[i].includes(searchLine)) {
        return i + 1;
      }
    }
  } catch {}
  return 1;
}

/**
 * Extract target file path and line number from tool execution input.
 */
export function extractEditLocation(
  toolName: string,
  input: any
): { path: string; line: number } | null {
  const filePath = input?.path || input?.file;
  if (!filePath || typeof filePath !== "string") return null;

  let targetLine = 1;
  if (typeof input?.line === "number" && input.line > 0) {
    targetLine = input.line;
  } else if (toolName === "edit" && Array.isArray(input?.edits) && input.edits.length > 0) {
    targetLine = findEditLineNumber(filePath, input.edits);
  }

  return { path: filePath, line: targetLine };
}

/**
 * Record an edit in state.recentEdits for later retrieval via /follow.
 */
export function recordEditLocation(
  state: { recentEdits: EditLocation[] },
  toolName: string,
  input: any
): EditLocation | null {
  const loc = extractEditLocation(toolName, input);
  if (!loc) return null;

  const item: EditLocation = {
    path: loc.path,
    line: loc.line,
    toolName,
    timestamp: Date.now(),
  };

  state.recentEdits = [
    item,
    ...state.recentEdits.filter((e) => !(e.path === item.path && e.line === item.line)),
  ].slice(0, 20);

  return item;
}

/**
 * Automatically navigate Neovim to the file and line just modified by edit or write.
 */
export async function handleEditAutoFollow(socket: string, toolName: string, input: any): Promise<void> {
  const loc = extractEditLocation(toolName, input);
  if (!loc) return;

  try {
    await openFile(socket, loc.path, loc.line);
  } catch {}
}

/**
 * Record parsed error findings in state.recentFindings for later retrieval via /qf.
 */
export function recordErrorFindings(
  state: { recentFindings: QuickfixItem[] },
  output: string
): QuickfixItem[] {
  const items = parseErrorLocations(output);
  if (items.length > 0) {
    state.recentFindings = items;
  }
  return items;
}

/**
 * Check if the target file has unsaved modifications in Neovim before editing.
 * If modified, triggers :wall to persist changes so Pi edits the latest buffer state.
 */
export async function handleDirtyBufferGuard(socket: string, input: any): Promise<void> {
  const filePath = input?.path || input?.file;
  if (!filePath || typeof filePath !== "string") return;

  try {
    const modified = await isBufferModified(socket, filePath);
    if (modified) {
      await saveAll(socket);
    }
  } catch {}
}

/**
 * Synchronize bash test or build failures to Neovim's quickfix list.
 */
export async function handleBashFailureSync(socket: string, output: string): Promise<boolean> {
  const items = parseErrorLocations(output);
  if (items.length === 0) return false;

  try {
    await setQuickfix(socket, items, `Pi Command Findings (${items.length})`);
    return true;
  } catch {
    return false;
  }
}
