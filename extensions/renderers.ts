import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function registerNvimToolRenderers(pi: ExtensionAPI): void {
  pi.registerToolRenderer((toolName: string, next) => {
    // Only intercept nvim-editor-mcp tools
    if (!toolName.includes("nvim-editor-mcp")) {
      return next();
    }

    const shortName = toolName.split("__").pop() || toolName;

    return {
      renderCall(args: any, theme, context) {
        if (shortName === "open_file") {
          const path = args?.path || "";
          const line = args?.line || 1;
          return new Text(theme.fg("toolTitle", "Neovim") + " " + theme.fg("dim", `open ${path}:${line}`), 0, 0);
        }
        if (shortName === "set_quickfix") {
          const count = Array.isArray(args?.items) ? args.items.length : 0;
          const title = args?.title || "Findings";
          return new Text(
            theme.fg("toolTitle", "Neovim Quickfix") + " " + theme.fg("dim", `${title} (${count} items)`),
            0,
            0
          );
        }
        if (shortName === "get_diagnostics") {
          const p = args?.path ? ` (${args.path})` : "";
          return new Text(theme.fg("toolTitle", "Neovim LSP Diagnostics") + theme.fg("dim", p), 0, 0);
        }
        if (shortName === "nvim_exec_lua") {
          return new Text(theme.fg("toolTitle", "Neovim Lua") + " " + theme.fg("dim", "eval"), 0, 0);
        }
        if (shortName === "notify") {
          const msg = args?.message || "";
          return new Text(theme.fg("toolTitle", "Neovim Notify") + " " + theme.fg("dim", `"${msg}"`), 0, 0);
        }
        return next()?.renderCall?.(args, theme, context) ?? new Text(theme.fg("toolTitle", toolName), 0, 0);
      },

      renderResult(result: any, { expanded }, theme, context) {
        // Extract raw content
        const content = result.content?.[0];
        const rawText = content && "text" in content ? String(content.text) : "";

        if (shortName === "get_diagnostics") {
          try {
            const diags = JSON.parse(rawText);
            if (Array.isArray(diags)) {
              const errors = diags.filter((d: any) => d.severity === 1).length;
              const warns = diags.filter((d: any) => d.severity === 2).length;
              const others = diags.length - errors - warns;

              let summary = theme.fg("success", `✓ Found ${diags.length} diagnostic(s)`);
              if (errors > 0) summary += " " + theme.fg("error", `(${errors} error${errors > 1 ? "s" : ""})`);
              if (warns > 0) summary += " " + theme.fg("warning", `(${warns} warning${warns > 1 ? "s" : ""})`);
              if (others > 0) summary += " " + theme.fg("dim", `(${others} other)`);

              if (!expanded || diags.length === 0) {
                return new Text(summary, 0, 0);
              }

              const lines = [summary];
              for (const d of diags.slice(0, 20)) {
                const sevLabel = d.severity === 1 ? theme.fg("error", "[error]") : theme.fg("warning", "[warn]");
                const loc = theme.fg("dim", `${d.path}:${d.line}:${d.col}`);
                lines.push(`  ${sevLabel} ${loc} ${d.message} ${d.source ? theme.fg("dim", "(" + d.source + ")") : ""}`);
              }
              if (diags.length > 20) {
                lines.push(theme.fg("dim", `  ... and ${diags.length - 20} more`));
              }
              return new Text(lines.join("\n"), 0, 0);
            }
          } catch {}
        }

        if (shortName === "list_nvim_instances") {
          const lines = rawText.split("\n").map((line: string) => {
            if (line.includes("[attached]")) {
              return theme.fg("success", "● ") + line;
            }
            if (line.includes("[recommended]")) {
              return theme.fg("warning", "◆ ") + line;
            }
            return theme.fg("dim", "○ ") + line;
          });
          return new Text(lines.join("\n"), 0, 0);
        }

        if (shortName === "set_quickfix") {
          return new Text(theme.fg("success", `✓ ${rawText}`), 0, 0);
        }

        return next()?.renderResult?.(result, { expanded, isPartial: false }, theme, context) ?? new Text(rawText, 0, 0);
      },
    };
  });
}
