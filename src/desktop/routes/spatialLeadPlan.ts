import { z } from "zod";

export function parseSpatialLeadPlan(raw: string, agents: readonly string[]) {
  const plan = z.array(z.object({
    title: z.string().trim().min(1).transform((title) => title.slice(0, 24)),
    agent: z.string().trim().min(1).refine((agent) => agents.includes(agent)),
    prompt: z.string().trim().min(1),
    isolateWorktree: z.boolean(),
  })).min(2).max(4);

  // Only open a candidate at an array of objects. Ignore prose, citations and
  // code fences; brackets inside JSON strings never affect array depth.
  let start = -1;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (start === -1) {
      if (char !== "[") continue;
      let next = i + 1;
      while (next < raw.length && /\s/.test(raw[next])) next++;
      if (raw[next] !== "{") continue;
      start = i;
    }
    if (quoted && char === "\\") {
      i++;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === "[") depth++;
    if (char !== "]" || --depth !== 0) continue;
    try {
      const result = plan.safeParse(JSON.parse(raw.slice(start, i + 1)));
      if (result.success) return result.data;
    } catch {
      // A bracketed example may precede the actual plan.
    }
    start = -1;
  }
  return null;
}
