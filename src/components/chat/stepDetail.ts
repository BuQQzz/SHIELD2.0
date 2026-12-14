/** The short detail shown after a step's label, and a tool result's readable text */

/** Pull the readable payload out of the <tool_result> envelope */
export function resultBody(content: string): string {
  const result = content.match(/<result>([\s\S]*?)<\/result>/);
  if (result?.[1]) return result[1].trim();
  const error = content.match(/<error>([\s\S]*?)<\/error>/);
  if (error?.[1]) return error[1].trim();
  return content.trim();
}

/** "+4 −2" from edit_file's unified diff, or null if it is not one */
export function diffStat(body: string): string | null {
  if (!/^@@ /m.test(body)) return null;
  let added = 0;
  let removed = 0;
  for (const line of body.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return `+${added} −${removed}`;
}

/** Short muted detail after the label; "" when the label says it all */
export function stepDetail(
  tool: string,
  body: string,
  success: boolean
): string {
  if (!success) return body.split("\n")[0]?.slice(0, 100) ?? "failed";
  if (/^Successfully (wrote|created)/i.test(body)) return "";

  const diff = tool === "edit_file" ? diffStat(body) : null;
  if (diff) return diff;

  if (tool === "web_search" || tool === "search_memory") {
    const results = (body.match(/^\d+\. /gm) ?? []).length;
    const noun = tool === "search_memory" ? "match" : "result";
    return results
      ? `${results} ${noun}${results === 1 ? "" : noun === "match" ? "es" : "s"}`
      : `no ${noun}${noun === "match" ? "es" : "s"}`;
  }
  if (tool === "open_memory") return "";
  if (tool === "delegate") {
    // formatReport's first line: "[coder · DONE · 3 steps · context 41%] handoff h2"
    const report = body.match(/^\[\w+ · (\w+) · (\d+) steps?/);
    return report
      ? `${report[1]!.toLowerCase()} · ${report[2]} step${report[2] === "1" ? "" : "s"}`
      : "";
  }
  if (tool === "update_plan") {
    // "[x] Read cart.js" lines in planSavedText's answer
    const done = (body.match(/^\[x\] /gm) ?? []).length;
    const steps = (body.match(/^\[[x> ]\] /gm) ?? []).length;
    return steps ? `${done} of ${steps} done` : "";
  }
  if (tool === "fetch_page") {
    const part = body.match(/\[Characters ([\d,]+)-([\d,]+) of ([\d,]+)/);
    return part ? `characters ${part[1]}-${part[2]} of ${part[3]}` : "";
  }
  if (tool === "run_command") {
    const run = body.match(/^Exit code (\S+) · ([\d.]+ s)/);
    if (!run) return "";
    // terminalTool's note on an exit code 0 with failure-looking lines
    const flagged = body.match(/\[Exit code 0, but (\d+) lines? of the output/);
    const failures = flagged
      ? ` · ${flagged[1]} possible failure${flagged[1] === "1" ? "" : "s"}`
      : "";
    return `exit ${run[1]} · ${run[2]}${failures}`;
  }

  const files = (body.match(/\[FILE\]/g) ?? []).length;
  const dirs = (body.match(/\[DIR\]/g) ?? []).length;
  if (files || dirs) {
    const parts = [];
    if (files) parts.push(`${files} file${files === 1 ? "" : "s"}`);
    if (dirs) parts.push(`${dirs} folder${dirs === 1 ? "" : "s"}`);
    return parts.join(", ");
  }

  const lines = body.split("\n").length;
  return body.length > 120
    ? `${lines.toLocaleString("en-US")} line${lines === 1 ? "" : "s"}`
    : body.split("\n")[0]!.slice(0, 80);
}
