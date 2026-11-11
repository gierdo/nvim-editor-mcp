import test from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  extractEditLocation,
  findEditLineNumber,
  parseErrorLocations,
  recordEditLocation,
  recordErrorFindings,
} from "../../extensions/reactive.ts";
import type { EditLocation, QuickfixItem } from "../../extensions/types.ts";

test("parseErrorLocations extracts Python tracebacks", () => {
  const output = `
Traceback (most recent call last):
  File "/app/src/main.py", line 42, in run_app
    raise ValueError("Invalid configuration")
ValueError: Invalid configuration
  `;
  const items = parseErrorLocations(output);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].path, "/app/src/main.py");
  assert.strictEqual(items[0].line, 42);
  assert.match(items[0].text, /run_app/);
});

test("parseErrorLocations extracts Pytest FAILED summaries", () => {
  const output = `
=========================== FAILURES ===========================
FAILED tests/test_server.py::test_connection - AssertionError: assert False
=================== 1 failed in 0.12s ===================
  `;
  const items = parseErrorLocations(output);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].path, "tests/test_server.py");
  assert.strictEqual(items[0].line, 1);
  assert.match(items[0].text, /test_connection/);
});

test("parseErrorLocations extracts TypeScript compiler errors", () => {
  const output = `
src/index.ts(15,22): error TS2339: Property 'foo' does not exist on type 'Bar'.
src/types.ts(8,5): error TS2304: Cannot find name 'MissingType'.
  `;
  const items = parseErrorLocations(output);
  assert.strictEqual(items.length, 2);
  assert.strictEqual(items[0].path, "src/index.ts");
  assert.strictEqual(items[0].line, 15);
  assert.strictEqual(items[0].col, 22);
  assert.match(items[0].text, /TS2339/);

  assert.strictEqual(items[1].path, "src/types.ts");
  assert.strictEqual(items[1].line, 8);
  assert.strictEqual(items[1].col, 5);
});

test("parseErrorLocations extracts Rust/Cargo errors", () => {
  const output = `
error[E0425]: cannot find value 'x' in this scope
  --> src/main.rs:10:9
   |
10 |     let _ = x + 1;
   |             ^ not found in this scope
  `;
  const items = parseErrorLocations(output);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].path, "src/main.rs");
  assert.strictEqual(items[0].line, 10);
  assert.strictEqual(items[0].col, 9);
});

test("parseErrorLocations deduplicates identical errors", () => {
  const output = `
src/main.py:10: error message
src/main.py:10: error message
  `;
  const items = parseErrorLocations(output);
  assert.strictEqual(items.length, 1);
});

test("parseErrorLocations handles empty or non-error output cleanly", () => {
  assert.deepStrictEqual(parseErrorLocations(""), []);
  assert.deepStrictEqual(parseErrorLocations("All 25 tests passed successfully in 0.4s!"), []);
});

test("findEditLineNumber resolves correct 1-based line from edits", () => {
  const tmpFile = path.join(os.tmpdir(), `test_edit_${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, "line 1\nline 2\nconst targetVariable = 42;\nline 4\n");

  try {
    const line = findEditLineNumber(tmpFile, [
      { oldText: "const old = 0;", newText: "const targetVariable = 42;" },
    ]);
    assert.strictEqual(line, 3);

    // Fallback if text not found
    const fallback = findEditLineNumber(tmpFile, [{ newText: "nonExistentLine" }]);
    assert.strictEqual(fallback, 1);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test("extractEditLocation extracts path and line", () => {
  const locWrite = extractEditLocation("write", { path: "src/new.ts" });
  assert.deepStrictEqual(locWrite, { path: "src/new.ts", line: 1 });

  const locExplicitLine = extractEditLocation("write", { path: "src/new.ts", line: 42 });
  assert.deepStrictEqual(locExplicitLine, { path: "src/new.ts", line: 42 });

  const locInvalid = extractEditLocation("edit", {});
  assert.strictEqual(locInvalid, null);
});

test("recordEditLocation prepends and caps recentEdits", () => {
  const state: { recentEdits: EditLocation[] } = { recentEdits: [] };

  recordEditLocation(state, "write", { path: "file1.ts" });
  recordEditLocation(state, "write", { path: "file2.ts" });
  assert.strictEqual(state.recentEdits.length, 2);
  assert.strictEqual(state.recentEdits[0].path, "file2.ts");
  assert.strictEqual(state.recentEdits[1].path, "file1.ts");

  // Re-editing file1 brings it to the front
  recordEditLocation(state, "edit", { path: "file1.ts", line: 10 });
  assert.strictEqual(state.recentEdits[0].path, "file1.ts");
  assert.strictEqual(state.recentEdits[0].line, 10);
});

test("recordErrorFindings parses and records compiler errors", () => {
  const state: { recentFindings: QuickfixItem[] } = { recentFindings: [] };
  const output = `src/main.py:42:10: error: undefined name 'foo'`;

  const recorded = recordErrorFindings(state, output);
  assert.strictEqual(recorded.length, 1);
  assert.strictEqual(state.recentFindings.length, 1);
  assert.strictEqual(state.recentFindings[0].path, "src/main.py");
  assert.strictEqual(state.recentFindings[0].line, 42);
});
