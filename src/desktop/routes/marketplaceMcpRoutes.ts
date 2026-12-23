import { saveProjectSettings } from "../../input/configLoader.js";
import {
  inspectBundleSource,
  installPluginBundle,
  listInstalledBundles,
  uninstallPluginBundle,
} from "../../extensions/pluginBundleManager.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

export async function handleMarketplaceMcpAndConnectorRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, parsedUrl, controller, buildStateSnapshot } = ctx;

      if (method === "GET" && pathname === "/api/mcp-list") {
        sendJson(res, 200, { servers: controller.config.mcpServers ?? [] });
        return true;
      }

      if (method === "POST" && pathname === "/api/mcp-toggle") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "name is required" });
          return true;
        }
        const disabled = typeof body.disabled === "boolean" ? body.disabled : undefined;
        let updatedEntry: typeof controller.config.mcpServers[number] | undefined;
        const nextList = (controller.config.mcpServers ?? []).map((m) => {
          if (m.name !== name) return m;
          updatedEntry = { ...m, disabled: disabled ?? !m.disabled };
          return updatedEntry;
        });
        controller.config.mcpServers = nextList;
        saveProjectSettings(controller.config.workspaceRoot, { mcpServers: nextList });
        let runtimeRes: { connected: boolean; toolCount: number; error?: string } | undefined;
        if (updatedEntry) {
          runtimeRes = await controller.upsertMcpServerRuntime(updatedEntry);
        }
        sendJson(res, 200, { ok: true, servers: nextList, runtime: runtimeRes, state: buildStateSnapshot() });
        return true;
      }

      if (method === "DELETE" && pathname === "/api/mcp") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) {
          sendJson(res, 400, { error: "name is required" });
          return true;
        }
        const nextList = (controller.config.mcpServers ?? []).filter((m) => m.name !== name);
        controller.config.mcpServers = nextList;
        saveProjectSettings(controller.config.workspaceRoot, { mcpServers: nextList });
        controller.removeMcpServerRuntime(name);
        sendJson(res, 200, { ok: true, servers: nextList, state: buildStateSnapshot() });
        return true;
      }

      if (method === "POST" && pathname === "/api/mcp-add") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const url = typeof body.url === "string" ? body.url.trim() : "";
        const command = typeof body.command === "string" ? body.command.trim() : "";
        const args = Array.isArray(body.args)
          ? body.args.map(String)
          : typeof body.args === "string" && body.args.trim()
            ? body.args.trim().split(/\s+/)
            : [];
        if (!name || (!url && !command)) {
          sendJson(res, 400, { error: "name and either url or command are required" });
          return true;
        }
        const env =
          body.env && typeof body.env === "object" && !Array.isArray(body.env)
            ? Object.fromEntries(
                Object.entries(body.env as Record<string, unknown>)
                  .map(([k, v]) => [k.trim(), String(v ?? "").trim()])
                  .filter(([k, v]) => k && v),
              )
            : undefined;
        const headers =
          body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
            ? Object.fromEntries(
                Object.entries(body.headers as Record<string, unknown>)
                  .map(([k, v]) => [k.trim(), String(v ?? "").trim()])
                  .filter(([k, v]) => k && v),
              )
            : undefined;
        const entry = url
          ? headers && Object.keys(headers).length > 0
            ? { name, url, headers }
            : { name, url }
          : env && Object.keys(env).length > 0
            ? { name, command, args, env }
            : { name, command, args };
        const nextList = [...controller.config.mcpServers.filter((m) => m.name !== name), entry];
        controller.config.mcpServers = nextList;
        saveProjectSettings(controller.config.workspaceRoot, { mcpServers: nextList });
        const runtime = await controller.upsertMcpServerRuntime(entry);
        const msg = runtime.connected
          ? `已添加并实时连接 MCP "${name}"（发现 ${runtime.toolCount} 个工具）`
          : `已保存 MCP "${name}"，但即时连接未成功：${runtime.error || "请检查配置或环境变量"}`;
        sendJson(res, 200, { ok: true, runtime, message: msg, state: buildStateSnapshot() });
        return true;
      }

      if (method === "GET" && pathname === "/api/bundles") {
        const bundles = listInstalledBundles(controller.config.workspaceRoot);
        sendJson(res, 200, { bundles });
        return true;
      }

      if (method === "POST" && pathname === "/api/bundles/inspect") {
        const body = await readJsonBody(req);
        const source = String(body.source ?? "").trim();
        const inspected = await inspectBundleSource(source);
        if (!inspected.ok) {
          sendJson(res, 400, { ok: false, error: inspected.error });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          manifest: inspected.manifest,
          sourceKind: inspected.parsed.kind,
          resolvedBranch: inspected.resolvedBranch,
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/bundles/install") {
        const body = await readJsonBody(req);
        const source = String(body.source ?? "").trim();
        const configValues =
          body.configValues && typeof body.configValues === "object" && !Array.isArray(body.configValues)
            ? Object.fromEntries(
                Object.entries(body.configValues as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")]),
              )
            : {};
        const result = await installPluginBundle(controller.config.workspaceRoot, source, configValues);
        if (!result.ok) {
          sendJson(res, 400, { ok: false, error: result.error });
          return true;
        }
        controller.skillLoader.reload();
        sendJson(res, 200, {
          ok: true,
          record: result.record,
          bundles: listInstalledBundles(controller.config.workspaceRoot),
          state: buildStateSnapshot(),
        });
        return true;
      }

      if (method === "DELETE" && pathname === "/api/bundles") {
        const slug = (parsedUrl.searchParams.get("slug") || "").trim();
        const result = uninstallPluginBundle(controller.config.workspaceRoot, slug);
        if (!result.ok) {
          sendJson(res, 400, { ok: false, error: result.error });
          return true;
        }
        controller.skillLoader.reload();
        sendJson(res, 200, {
          ok: true,
          message: result.message,
          bundles: listInstalledBundles(controller.config.workspaceRoot),
          state: buildStateSnapshot(),
        });
        return true;
      }

      if (method === "GET" && pathname === "/api/connectors") {
        sendJson(res, 200, { connectors: controller.connectorService.listConnectors() });
        return true;
      }

      if (method === "POST" && pathname === "/api/connectors/configure") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;
        const result = await controller.connectorService.configureConnector(id, apiKey);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          connectors: controller.connectorService.listConnectors(),
          state: buildStateSnapshot(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/connectors/oauth/start") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        const result = await controller.connectorService.startOAuthFlow(id);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          connectors: controller.connectorService.listConnectors(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/connectors/check") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        const result = await controller.connectorService.checkConnector(id);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          connectors: controller.connectorService.listConnectors(),
          state: buildStateSnapshot(),
        });
        return true;
      }

      if (method === "POST" && pathname === "/api/connectors/disconnect") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        const result = await controller.connectorService.disconnectConnector(id);
        sendJson(res, result.ok ? 200 : 400, {
          ...result,
          connectors: controller.connectorService.listConnectors(),
          state: buildStateSnapshot(),
        });
        return true;
      }

  return false;
}
