import { describe, expect, it, vi } from "vitest";
import { buildSessionTimeline } from "../../input/sessionTimelineBuilder.js";
import { handleSessionAndSettingsRoutes } from "../routes/sessionAndSettingsRoutes.js";
import type { RouteContext } from "../routes/routeContext.js";

const output = "完整内容".repeat(5000);
const records: Parameters<typeof buildSessionTimeline>[0] = [
  { step: 1, type: "message", timestamp: 1, message: { role: "user", content: "<hook-context>hidden</hook-context>Hello" } },
  { step: 1, type: "message", timestamp: 2, message: { role: "assistant", content: "", toolCalls: [{ id: "c", name: "Read", arguments: {} }] } },
  ...Array.from({ length: 400 }, (_, timestamp) => ({ step: 1, type: "message" as const, timestamp, message: { role: "assistant" as const, content: String(timestamp) } })),
  { step: 1, type: "message", timestamp: 500, message: { role: "tool", toolCallId: "c", content: output } },
];

async function request(query: string, pathname = '/api/sessions/timeline', history = records) {
  const parsedUrl = new URL(`http://localhost${pathname}?${query}`);
  const res = { writeHead: vi.fn(), end: vi.fn() };
  const controller = { config: { workspaceRoot: "root" }, getSessionId: () => "a",
    getSessionTimeline: (limit: number, end?: number) => buildSessionTimeline(history, limit, end) };
  await handleSessionAndSettingsRoutes({ pathname, parsedUrl, res, controller, method: "GET" } as unknown as RouteContext);
  return { status: res.writeHead.mock.calls[0][0], body: JSON.parse(res.end.mock.calls[0][0]) };
}

describe("timeline history", () => {
  it("pages before the snapshot without losing tool results or editing model records", async () => {
    const snapshot = buildSessionTimeline(records);
    expect(snapshot).toHaveLength(400);
    const query = "sessionId=a&workspaceRoot=root&limit=1&before=";
    const first = await request(query + snapshot[0].id);
    expect(first.status).toBe(200);
    expect(first.body.items).toMatchObject([{ id: "hist_2", kind: "tool", output }]);
    const last = await request(query + first.body.nextBefore);
    expect(last.body.items).toMatchObject([{ id: "hist_1", text: "Hello" }]);
    expect(last.body.nextBefore).toBeNull();
    expect(JSON.stringify(records[0])).toContain("hidden");
  });

  it('defers large output and rejects stale requests', async () => {
    const content = '中文'.repeat(100000);
    const diff = '+added\n-removed';
    const history = [...records.slice(0, -1), { type: 'message' as const, timestamp: 501, step: 2,
      message: { role: 'tool' as const, toolCallId: 'c', content, diff } }];
    const page = await request('sessionId=a&workspaceRoot=root&before=hist_3&limit=1', '/api/sessions/timeline', history);
    const card = page.body.items[0];
    expect(card.output).toBe(content.slice(0, 512));
    expect(card.diff).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(card))).toBeLessThan(2500);
    const [route, query] = card.detailUrl.split('?');
    expect((await request(query, route, history)).body).toEqual({ output: content, diff });
    expect((await request(query, route, records)).status).toBe(409);
    expect((await request(query.replace('sessionId=a', 'sessionId=b'), route, history)).status).toBe(409);
  });

  it('refreshes paged tool metadata after a replacement result', () => {
    const history = [...records];
    const replace = (content: string, diff: string) => history.push({ type: 'message', timestamp: 502, step: 2,
      message: { role: 'tool', toolCallId: 'c', content, diff } });
    replace('a'.repeat(70000), '+added');
    expect(buildSessionTimeline(history)[0].id).toBe('hist_3');
    const card = () => buildSessionTimeline(history, 1, 2)[0];
    const old = card();
    expect(old.diffStats).toEqual({ added: 1, removed: 0 });
    replace('b'.repeat(70000), '-removed');
    expect(card().outputVersion).not.toBe(old.outputVersion);
    expect(card().diffStats).toEqual({ added: 0, removed: 1 });
    replace('short', '');
    expect(card()).not.toHaveProperty('diff');
    expect(card()).not.toHaveProperty('outputVersion');
    expect(card()).not.toHaveProperty('diffStats');
  });

  it('merges late results without changing prior snapshots and resets on rewind', () => {
    const active = records.slice(0, -1);
    const initial = buildSessionTimeline(active, Infinity);
    active.push(records.at(-1)!);
    const updated = buildSessionTimeline(active, Infinity);
    expect(initial[1].output).toBe('');
    expect(updated[1].output).toBe(output);
    expect(updated).toEqual(buildSessionTimeline([...active], Infinity));
    const rewound = active.slice(0, 2);
    expect(buildSessionTimeline(rewound)).toEqual(initial.slice(0, 2));
  });

  it("rejects invalid cursors, excessive limits and stale scope", async () => {
    const query = "sessionId=a&workspaceRoot=root&before=";
    expect((await request(query + "hist_0")).status).toBe(400);
    expect((await request(query + "hist_2&limit=101")).status).toBe(400);
    expect((await request(query + "hist_999")).status).toBe(409);
    expect((await request("sessionId=b&workspaceRoot=root&before=hist_2")).status).toBe(409);
    expect((await request("sessionId=a&workspaceRoot=other&before=hist_2")).status).toBe(409);
  });
});
