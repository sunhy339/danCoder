import { createHash } from 'node:crypto';
import type { SessionRecord } from "../contracts/types.js";

function sanitizeTimelineUserText(raw: string): string {
  const mcpMatch = raw.match(
    /^<mcp_directive\s+server="([^"]+)">[\s\S]*?<\/mcp_directive>\s*([\s\S]*)$/i,
  );
  if (mcpMatch) {
    const serverName = mcpMatch[1].trim();
    const tail = mcpMatch[2].trim();
    const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
    const userReq = reqMatch ? reqMatch[1].trim() : tail;
    return userReq ? `/mcp:${serverName} ${userReq}` : `/mcp:${serverName}`;
  }
  const skillMatch = raw.match(
    /^Follow the instructions of skill "\/?([^"]+)" below:\s*<skill\s+name="[^"]+">[\s\S]*?<\/skill>\s*([\s\S]*)$/i,
  );
  if (skillMatch) {
    const skillName = skillMatch[1].trim();
    const tail = skillMatch[2].trim();
    const reqMatch = tail.match(/^User request:\s*([\s\S]*)$/i);
    const userReq = reqMatch ? reqMatch[1].trim() : "";
    return userReq ? `/${skillName} ${userReq}` : `/${skillName}`;
  }
  const steerMatch = raw.match(
    /<system-reminder>\s*User sent mid-turn steering update\(s\):\s*([\s\S]*?)\s*<\/system-reminder>/i,
  );
  if (steerMatch) {
    return steerMatch[1]
      .split(/\r?\n/)
      .map((ln) => ln.replace(/^\s*-\s+/, "").trim())
      .filter(Boolean)
      .join("\n");
  }
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<relevant-memories>[\s\S]*?<\/relevant-memories>/gi, "")
    .replace(/<hook-context>[\s\S]*?<\/hook-context>/gi, "")
    .replace(/<agent_team_directive>[\s\S]*?<\/agent_team_directive>/gi, "")
    .replace(/<skill-activated\b[\s\S]*?<\/skill-activated>/gi, "")
    .replace(/<mcp_directive\b[\s\S]*?<\/mcp_directive>/gi, "")
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, "")
    .trim();
}

// SessionStore appends in place and replaces the array on rewind or reload.
const projections = new WeakMap<readonly SessionRecord[], {
  count: number;
  items: Array<Record<string, unknown>>;
  toolMap: Map<string, Record<string, unknown>>;
}>();

/**
 * Projects raw persisted session records into a clean chronological UI timeline
 * (user messages, thinking blocks, assistant replies, merged tool cards, and notices).
 */
export function buildSessionTimeline(
  records: readonly SessionRecord[],
  limit = 400,
  end?: number,
): Array<Record<string, unknown>> {
  let view = projections.get(records);
  if (!view || records.length < view.count) {
    view = { count: 0, items: [], toolMap: new Map() };
    projections.set(records, view);
  }
  const { items, toolMap } = view;
  let seq = items.length;

  for (; view.count < records.length; view.count++) {
    const rec = records[view.count];
    if (rec.type === "notice") {
      const rawNotice = rec.text.trim();
      if (
        !rec.isError &&
        /^(Auto-saved durable memory|AutoDream|Persisted allow rule|已永久保存放行规则|Loaded \d+ plugin|Connected \d+ MCP|\[subagent:|Auto-verification sensor|Verification gate:|Repeat-failure|Doom[- ]loop|Context window overflowed|Queued steering|Injected & persisted|Switched |Resumed session:|Session not found:|Started (?:a )?new session|Cleared (?:current )?session)/i.test(
          rawNotice,
        )
      ) {
        continue;
      }
      const normalizedText = /^(Interrupt signal sent|已发送中断信号|Turn interrupted|Stopped after \d+ steps)/i.test(rawNotice)
        ? "已停止"
        : rec.text;
      items.push({
        id: `hist_${++seq}`,
        kind: "notice",
        text: normalizedText,
        isError: Boolean(rec.isError),
      });
      continue;
    }
    if (rec.type === "verification") {
      let targetIdx = -1;
      if (rec.turnId) {
        for (let j = items.length - 1; j >= 0; j--) {
          if (items[j]?.kind === "assistant" && items[j]?.turnId === rec.turnId) {
            targetIdx = j;
            break;
          }
        }
      }
      if (targetIdx < 0) {
        for (let j = items.length - 1; j >= 0; j--) {
          if (items[j]?.kind === "user") break;
          if (items[j]?.kind === "assistant") {
            if (rec.turnId && items[j]?.turnId && items[j]?.turnId !== rec.turnId) continue;
            targetIdx = j;
            break;
          }
        }
      }
      if (targetIdx >= 0) {
        items[targetIdx].verificationState = rec.state;
        items[targetIdx].verificationEvidence = rec.evidence;
        if (typeof rec.editEpoch === "number") {
          items[targetIdx].verificationEditEpoch = rec.editEpoch;
        }
      }
      continue;
    }
    if (rec.type === "summary_anchor") {
      const cleanedSummary = (rec.summary || "")
        .replace(/\n*=== Durable Progress Anchor[\s\S]*$/i, "")
        .replace(/\n*<post-compact-files>[\s\S]*?<\/post-compact-files>/gi, "")
        .replace(/\n*Full pre-compaction transcript on disk[\s\S]*$/i, "")
        .replace(/\n*Auto-compaction completed mid-turn:[\s\S]*$/i, "")
        .trim();
      items.push({
        id: `hist_${++seq}`,
        kind: "notice",
        text: cleanedSummary ? `上下文已压缩（点击查看摘要）\n${cleanedSummary}` : "上下文已压缩",
        isError: false,
        timestamp: rec.timestamp,
      });
      continue;
    }
    if (rec.type !== "message") continue;
    const m = rec.message;
    const ts = rec.timestamp;
    if (m.role === "user") {
      const text = sanitizeTimelineUserText(m.content || "");
      const imgs = m.images?.map((img) => img.dataUrl).filter(Boolean);
      if (!text && (!imgs || imgs.length === 0)) continue;
      items.push({
        id: `hist_${++seq}`,
        kind: "user",
        text,
        timestamp: ts,
        images: imgs && imgs.length > 0 ? imgs : undefined,
        imagesCount: imgs?.length || 0,
      });
    } else if (m.role === "assistant") {
      if (m.thinking && m.thinking.trim()) {
        items.push({
          id: `hist_${++seq}`,
          kind: "thinking",
          text: m.thinking.trim(),
          streaming: false,
        });
      }
      if (m.content && m.content.trim()) {
        items.push({
          id: `hist_${++seq}`,
          kind: "assistant",
          text: m.content,
          timestamp: ts,
          ...(m.turnId ? { turnId: m.turnId } : {}),
        });
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          let parsedArgs: Record<string, unknown> = {};
          if (typeof tc.arguments === "string") {
            try {
              parsedArgs = JSON.parse(tc.arguments) as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
          } else if (tc.arguments && typeof tc.arguments === "object") {
            parsedArgs = tc.arguments as Record<string, unknown>;
          }
          const toolItem: Record<string, unknown> = {
            id: `hist_${++seq}`,
            kind: "tool",
            callId: tc.id,
            toolName: tc.name,
            args: parsedArgs,
            status: "ok",
            output: "",
          };
          toolMap.set(tc.id, toolItem);
          items.push(toolItem);
        }
      }
    } else if (m.role === "tool" && m.toolCallId) {
      const target = toolMap.get(m.toolCallId);
      if (target) {
        target.status = m.isError ? "error" : "ok";
        target.output = m.content || "";
        if (typeof m.durationMs === "number" && m.durationMs > 0) {
          target.durationMs = m.durationMs;
        }
        delete target.diff;
        if (m.diff) {
          target.diff = m.diff;
        } else {
          const diffIdx = (m.content || "").indexOf("--- ");
          if (diffIdx >= 0 && (m.content || "").includes("\n+++ ")) {
            target.diff = (m.content || "").slice(diffIdx);
          }
        }
        // A late result invalidates metadata already computed for an earlier page.
        delete target.outputVersion;
        delete target.diffStats;
      }
    }
  }
  const stop = end ?? items.length;
  if (stop > items.length) return [];
  return items.slice(Math.max(0, stop - limit), stop).map(item => {
    if (item.kind === 'tool' && !item.outputVersion) {
      const diff = typeof item.diff === 'string' ? item.diff : '';
      const output = typeof item.output === 'string' ? item.output : '';
      if (output.length + diff.length > 65536) {
        item.outputVersion = createHash('sha256').update(`${output.length}:`).update(output).update(diff).digest('hex');
        const added = diff.match(/^\+(?!\+\+)/gm)?.length ?? 0;
        const removed = diff.match(/^-(?!--)/gm)?.length ?? 0;
        item.diffStats = added || removed ? { added, removed } : undefined;
      }
    }
    return { ...item };
  });
}
