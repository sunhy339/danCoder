import type { RouteContext } from './routeContext.js';
import { sendJson } from './routeContext.js';

export function compactTimeline(items: Record<string, unknown>[], controller: RouteContext['controller']) {
  return items.map(item => {
    if (item.kind !== 'tool' || typeof item.outputVersion !== 'string') return item;
    const params = new URLSearchParams({ sessionId: controller.getSessionId(), workspaceRoot: controller.config.workspaceRoot,
      id: String(item.id), callId: String(item.callId), version: item.outputVersion });
    return { ...item, output: String(item.output).slice(0, 512), diff: undefined,
      detailUrl: `/api/sessions/tool-output?${params}` };
  });
}

export function sendToolOutput({ parsedUrl, controller, res }: RouteContext) {
  const params = parsedUrl.searchParams;
  const id = params.get('id');
  if (!id || !/^hist_[1-9]\d*$/.test(id)) return sendJson(res, 400, { error: 'Invalid history ID' });
  if (params.get('sessionId') !== controller.getSessionId() || params.get('workspaceRoot') !== controller.config.workspaceRoot) {
    return sendJson(res, 409, { error: 'Active session changed' });
  }
  const [item] = controller.getSessionTimeline(1, Number(id.slice(5)));
  if (item?.id !== id || item.kind !== 'tool' || item.callId !== params.get('callId') ||
      !item.outputVersion || item.outputVersion !== params.get('version')) {
    return sendJson(res, 409, { error: 'Tool result changed' });
  }
  sendJson(res, 200, { output: item.output, diff: item.diff });
}
