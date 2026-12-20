import { queryUsageSummary } from "../../core/usageLedger.js";
import { sendJson, type RouteContext } from "./routeContext.js";

/**
 * Full-pipeline observability endpoints:
 * - GET /api/observability/summary?days=14  — unified token, cost, cache-hit, TTFT & tool reliability metrics
 */
export async function handleObservabilityRoutes(ctx: RouteContext): Promise<boolean> {
  const { method, pathname, parsedUrl, res, controller } = ctx;

  if (method === "GET" && pathname === "/api/observability/summary") {
    const rawDays = Number(parsedUrl.searchParams.get("days") ?? "14");
    const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(90, Math.floor(rawDays))) : 14;
    const dailyBudgetUsd = controller.config.maxSessionCostUsd ?? 0;
    const summary = queryUsageSummary({ days, dailyBudgetUsd });
    sendJson(res, 200, summary);
    return true;
  }

  if (method === "GET" && pathname === "/api/lsp/status") {
    sendJson(res, 200, { ok: true, ...controller.persistentLsp.getStatusReport() });
    return true;
  }

  if (method === "GET" && pathname === "/api/doctor") {
    sendJson(res, 200, { ok: true, report: controller.getDoctorReport() });
    return true;
  }

  return false;
}
