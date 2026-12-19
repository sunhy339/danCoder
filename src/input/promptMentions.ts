import type { McpClientManager } from "../extensions/mcpClient.js";
import type { SkillLoader } from "../extensions/skillLoader.js";

/**
 * Expands inline `@skill:<name>` and `@mcp:<server>` directives from raw user input.
 */
export function expandInlineSkillAndMcpMentions(
  rawPrompt: string,
  skillLoader: SkillLoader,
  mcpClient: McpClientManager,
): string[] {
  const inlineDirectives: string[] = [];

  const skillMentionRe = /(?:^|\s)@skill:([a-zA-Z0-9._-]+)/g;
  const seenInlineSkills = new Set<string>();
  let sm: RegExpExecArray | null;
  while ((sm = skillMentionRe.exec(rawPrompt)) !== null) {
    const sName = sm[1];
    if (seenInlineSkills.has(sName)) continue;
    seenInlineSkills.add(sName);
    skillLoader.reload();
    const body = skillLoader.readSkillBody(sName);
    if (body) {
      inlineDirectives.push(`<skill-activated name="${sName}">\n${body}\n</skill-activated>`);
    }
  }

  const mcpMentionRe = /(?:^|\s)@mcp:([a-zA-Z0-9._-]+)/g;
  const seenInlineMcp = new Set<string>();
  let mm: RegExpExecArray | null;
  while ((mm = mcpMentionRe.exec(rawPrompt)) !== null) {
    const srv = mm[1];
    if (seenInlineMcp.has(srv)) continue;
    seenInlineMcp.add(srv);
    const prefix = `mcp__${srv}__`;
    const tools = mcpClient
      .createToolDefinitions()
      .filter((t) => t.name.startsWith(prefix))
      .map((t) => t.name);
    const hint =
      tools.length > 0
        ? `Available tools on MCP server "${srv}": ${tools.join(", ")}. Use tool_search to inspect schemas and invoke them via call_deferred_tool to satisfy the user request.`
        : `MCP server "${srv}" is referenced. Use tool_search for "${srv}" and invoke its tools via call_deferred_tool to satisfy the user request.`;
    inlineDirectives.push(`<mcp_directive server="${srv}">\n${hint}\n</mcp_directive>`);
  }

  return inlineDirectives;
}
