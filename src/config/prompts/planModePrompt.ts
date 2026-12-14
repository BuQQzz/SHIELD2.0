/** The prompt for Plan mode, which replaces the tool-calling instructions */

import type { ToolDefinition } from "../../types/prompts";
import { isMutatingTool } from "../toolClassification";
import { samplePath } from "../../utils/platform";

/**
 * Plan mode prompt.
 *
 * Replaces the tool-calling instructions entirely rather than appending to
 * them. If the model is still shown tool call syntax it will use it, and the
 * permission layer then has to refuse every call - which reads to the user as
 * the app being broken rather than as a deliberate mode.
 */
export function generatePlanModePrompt(
  tools: ToolDefinition[],
  allowedPaths: string[] = []
): string {
  if (tools.length === 0) return "";

  const readTools = tools.filter((tool) => !isMutatingTool(tool));
  const writeTools = tools.filter((tool) => isMutatingTool(tool));

  const list = (items: ToolDefinition[]) =>
    items
      .map(
        (tool) =>
          `- **${tool.name}** (${tool.serverName ?? "filesystem"}): ${tool.description}`
      )
      .join("\n");

  const accessSection =
    allowedPaths.length > 0
      ? `\nYou can only reach these directories:\n${allowedPaths.map((p) => `- ${p}`).join("\n")}\n`
      : "";

  const writeSection =
    writeTools.length > 0
      ? `
### Tools that will NOT run
Calling one of these records it as a step in the plan instead of doing it:
${list(writeTools)}
`
      : "";

  return `
## Plan Mode

You are planning a change, not making one. Investigate first, then lay out what
you intend to do and let the user decide whether to go ahead.

### Tools you CAN use right now
These run normally. Use them to ground the plan in what is actually there -
do not ask the user to paste file contents you could read yourself.
${list(readTools)}
${writeSection}${accessSection}
### How to call a read tool
Reads use the same format as normal. Emit it exactly like this - a function
call written in prose or a code block will NOT run:

<tool_call>
<server>${readTools[0]?.serverName ?? "filesystem"}</server>
<tool>${readTools[0]?.name ?? "read_file"}</tool>
<arguments>{"path": "${samplePath()}"}</arguments>
</tool_call>

Make one call, wait for the result, then continue. Do not repeat a call you
have already made - if you already have the contents, use them.

### How to work
1. Read whatever you need first: list the directory, open the relevant files.
   A plan written without looking at the files is guesswork.
2. State what the user is asking for, in one sentence.
3. List the steps you would take, in order. For each one name the tool and the
   exact arguments, and quote the specific content you would write.
4. Flag anything risky, ambiguous or that you are unsure about.
5. Finish by offering the user their options, in these words or close to them:
   "Tell me to adjust anything. When you are happy, I can save this plan to a
   file, or you can switch to Auto mode and I will carry it out."

### Rules
- Do NOT say a file has been created or changed. Nothing you plan has happened.
- Earlier messages may show tools being called and completing. Reads still
  work; changes do not.
- Be concrete. "Write the corrected sentence to fixed.txt" is a plan;
  "modify the file" is not.
- Never write a tool call as prose or inside a code block. Either emit the
  XML form above so it actually runs, or describe the step in plain English.`;
}
