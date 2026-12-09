import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveProjectSettings, saveUserProviderProfile, saveUserSettings } from "../../input/configLoader.js";
import { proxyFetch } from "../../core/proxyFetch.js";
import {
  buildLocalSkillDetail,
  browseClawHubSkills,
  fetchClawHubSkillDetail,
  fetchClawHubSkillFile,
  fetchSkillsShDetail,
  installClawHubSkillBundle,
  type ClawHubSortMode,
} from "../skillMarketplace.js";
import {
  inspectBundleSource,
  installPluginBundle,
  listInstalledBundles,
  uninstallPluginBundle,
} from "../../extensions/pluginBundleManager.js";
import { readJsonBody, sendJson, type RouteContext } from "./routeContext.js";

export async function handleMarketplaceRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, method, pathname, parsedUrl, controller, buildStateSnapshot } = ctx;

      if (method === "GET" && pathname === "/api/skills") {
        controller.skillLoader.reload();
        const skills = controller.skillLoader.listSkills().map((s) => ({
          name: s.name,
          description: s.description,
          scope: s.scope,
          source: s.source,
          filePath: s.filePath,
          body: controller.skillLoader.readSkillBody(s.name) ?? "",
        }));
        sendJson(res, 200, { skills });
        return true;
      }

      if (method === "GET" && pathname === "/api/skills/detail") {
        const name = (parsedUrl.searchParams.get("name") ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found) {
          sendJson(res, 404, { error: `Skill "${name}" not found` });
          return true;
        }
        const detail = buildLocalSkillDetail(found.name, found.description, found.scope, found.source, found.filePath);
        sendJson(res, 200, { detail });
        return true;
      }

      if (method === "GET" && pathname === "/api/skills/file") {
        const name = (parsedUrl.searchParams.get("name") ?? "").trim();
        const rel = (parsedUrl.searchParams.get("path") ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found || !rel || rel.includes("..")) {
          sendJson(res, 404, { error: "Skill or file not found" });
          return true;
        }
        const dir = path.dirname(found.filePath);
        const abs = path.resolve(dir, rel);
        if (abs !== dir && !abs.startsWith(dir + path.sep) || !fs.existsSync(abs)) {
          sendJson(res, 403, { error: "Invalid file path" });
          return true;
        }
        try {
          const content = fs.readFileSync(abs, "utf8").slice(0, 120_000);
          sendJson(res, 200, { path: rel, content });
        } catch (err) {
          sendJson(res, 500, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "DELETE" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        controller.skillLoader.reload();
        const found = controller.skillLoader.listSkills().find((s) => s.name === name);
        if (!found) {
          sendJson(res, 404, { error: "Skill not found" });
          return true;
        }
        const skillDir = path.dirname(found.filePath);
        // Only allow deleting skills inside .dancoder/skills to avoid touching external tool directories unexpectedly
        const normalized = skillDir.replace(/\\/g, "/").toLowerCase();
        if (!normalized.includes("/.dancoder/skills/")) {
          sendJson(res, 400, { error: `该技能来自外部目录 (${found.source || found.scope})，请手动在文件管理器中管理` });
          return true;
        }
        fs.rmSync(skillDir, { recursive: true, force: true });
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (method === "POST" && pathname === "/api/skills") {
        const body = await readJsonBody(req);
        const rawName = String(body.name ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
        const description = String(body.description ?? "Custom DanCoder skill").trim();
        const content = String(body.content ?? "# Instructions\n1. Follow project conventions.\n").trim();
        const scope = body.scope === "user" ? "user" : "project";
        if (!rawName) {
          sendJson(res, 400, { error: "Skill name is required" });
          return true;
        }
        const skillDir =
          scope === "user"
            ? path.join(os.homedir(), ".dancoder", "skills", rawName)
            : path.join(controller.config.workspaceRoot, ".dancoder", "skills", rawName);
        fs.mkdirSync(skillDir, { recursive: true });
        const md = `---\nname: ${rawName}\ndescription: ${description}\n---\n\n${content}\n`;
        fs.writeFileSync(path.join(skillDir, "SKILL.md"), md, "utf8");
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true, name: rawName, filePath: path.join(skillDir, "SKILL.md") });
        return true;
      }

      if (method === "POST" && pathname === "/api/provider") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "custom").trim();
        const baseUrl = String(body.baseUrl ?? "").trim();
        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const model = String(body.model ?? "").trim();
        const rawProto = String(body.protocol ?? "openai");
        const allowedProtos = new Set(["openai", "openai-responses", "anthropic", "gemini", "azure-openai"]);
        const protocol = (allowedProtos.has(rawProto) ? rawProto : "openai") as import("../../contracts/types.js").ProviderProtocol;
        const apiVersion = typeof body.apiVersion === "string" ? body.apiVersion.trim() : undefined;
        const imageGenEnabled = typeof body.imageGenEnabled === "boolean" ? body.imageGenEnabled : undefined;
        const rawImgProto = String(body.imageGenProtocol ?? "openai-images");
        const imageGenProtocol = (
          rawImgProto === "gemini" || rawImgProto === "openai-chat" ? rawImgProto : "openai-images"
        ) as import("../../contracts/types.js").ImageGenProtocol;
        const imageGenModel = typeof body.imageGenModel === "string" ? body.imageGenModel.trim() : undefined;
        const imageGenBaseUrl = typeof body.imageGenBaseUrl === "string" ? body.imageGenBaseUrl.trim() : undefined;
        const imageGenApiKey = typeof body.imageGenApiKey === "string" ? body.imageGenApiKey.trim() : undefined;
        const rawProxyMode = String(body.proxyMode ?? "system");
        const proxyMode = (
          rawProxyMode === "direct" || rawProxyMode === "custom" ? rawProxyMode : "system"
        ) as import("../../contracts/types.js").ProxyMode;
        const proxyUrl = typeof body.proxyUrl === "string" ? body.proxyUrl.trim() : "";
        if (!baseUrl) {
          sendJson(res, 400, { error: "baseUrl is required" });
          return true;
        }
        const existingIdx = controller.config.providers.findIndex(
          (p) => p.name.toLowerCase() === name.toLowerCase(),
        );
        const prevProfile = existingIdx >= 0 ? controller.config.providers[existingIdx] : undefined;
        const resolvedImgKey = imageGenApiKey || prevProfile?.imageGenApiKey || undefined;
        const shouldActivate = body.activate !== false;
        const isEditingCurrent =
          controller.config.baseUrl.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, "") &&
          (controller.config.protocol ?? "openai") === protocol;
        const resolvedApiKey = apiKey || prevProfile?.apiKey || controller.config.apiKey;
        const resolvedModel = model || prevProfile?.defaultModel || controller.config.model;
        if (shouldActivate || isEditingCurrent) {
          controller.updateProviderRuntime({
            baseUrl,
            apiKey: resolvedApiKey,
            model: resolvedModel,
            protocol,
            apiVersion,
            imageGenEnabled,
            imageGenProtocol,
            imageGenModel,
            imageGenBaseUrl,
            imageGenApiKey: resolvedImgKey,
            proxyMode,
            proxyUrl: proxyMode === "custom" ? proxyUrl : "",
          });
          // Persist active provider & default model to ~/.dancoder/settings.json so new sessions & restarts keep it
          saveUserSettings({
            baseUrl,
            apiKey: resolvedApiKey,
            model: resolvedModel,
            protocol,
            apiVersion,
          });
        }
        saveUserProviderProfile({
          name,
          protocol,
          baseUrl,
          apiKey: resolvedApiKey,
          defaultModel: resolvedModel,
          apiVersion,
          imageGenEnabled,
          imageGenProtocol,
          imageGenModel,
          imageGenBaseUrl,
          imageGenApiKey: resolvedImgKey,
          proxyMode,
          proxyUrl: proxyMode === "custom" ? proxyUrl : "",
        });
        const updatedProfile = {
          name,
          protocol,
          baseUrl,
          apiKey: resolvedApiKey,
          defaultModel: resolvedModel,
          apiVersion,
          imageGenEnabled,
          imageGenProtocol,
          imageGenModel,
          imageGenBaseUrl,
          imageGenApiKey: resolvedImgKey,
          proxyMode,
          proxyUrl: proxyMode === "custom" ? proxyUrl : "",
        };
        if (existingIdx >= 0) controller.config.providers[existingIdx] = updatedProfile;
        else controller.config.providers.push(updatedProfile);
        sendJson(res, 200, { ok: true, state: buildStateSnapshot() });
        return true;
      }

      if (method === "POST" && (pathname === "/api/provider/test" || pathname === "/api/provider/fetch-models")) {
        const body = await readJsonBody(req);
        const baseUrl = String(body.baseUrl ?? controller.config.baseUrl).trim().replace(/\/+$/, "");
        const rawProto = String(body.protocol ?? "openai");
        const allowedProtos = new Set(["openai", "openai-responses", "anthropic", "gemini", "azure-openai"]);
        const protocol = allowedProtos.has(rawProto) ? rawProto : "openai";
        const rawKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
        const apiKey = rawKey || controller.config.apiKey;
        const rawProxyMode = String(body.proxyMode ?? "system");
        const proxyMode = (
          rawProxyMode === "direct" || rawProxyMode === "custom" ? rawProxyMode : "system"
        ) as import("../../contracts/types.js").ProxyMode;
        const proxyUrl = typeof body.proxyUrl === "string" ? body.proxyUrl.trim() : "";
        if (!baseUrl) {
          sendJson(res, 400, { ok: false, error: "接口地址不能为空" });
          return true;
        }
        const startedAt = Date.now();
        try {
          const cleanBase = baseUrl.replace(/\/responses$/, "");
          let modelsUrl = cleanBase.endsWith("/models") ? cleanBase : `${cleanBase}/models`;
          const headers: Record<string, string> = { Accept: "application/json" };
          if (protocol === "anthropic") {
            if (apiKey) headers["x-api-key"] = apiKey;
            headers["anthropic-version"] = "2023-06-01";
          } else if (protocol === "gemini") {
            if (apiKey) headers["x-goog-api-key"] = apiKey;
          } else if (protocol === "azure-openai") {
            if (apiKey) headers["api-key"] = apiKey;
            if (!modelsUrl.includes("api-version=")) {
              modelsUrl += `${modelsUrl.includes("?") ? "&" : "?"}api-version=2024-10-21`;
            }
          } else if (apiKey) {
            headers["Authorization"] = `Bearer ${apiKey}`;
          }
          const resp = await proxyFetch(
            modelsUrl,
            {
              method: "GET",
              headers,
              signal: AbortSignal.timeout(8000),
            },
            { proxyMode, proxyUrl },
          );
          const latencyMs = Date.now() - startedAt;
          if (!resp.ok) {
            const errText = (await resp.text().catch(() => "")).slice(0, 200);
            sendJson(res, 200, {
              ok: false,
              latencyMs,
              models: [],
              error: `HTTP ${resp.status}: ${errText || resp.statusText}`,
            });
            return true;
          }
          const data = (await resp.json().catch(() => ({}))) as {
            data?: Array<{ id?: string }>;
            models?: Array<{ name?: string }>;
          };
          const list = Array.isArray(data.data)
            ? data.data.map((m) => String(m.id ?? "").trim()).filter(Boolean)
            : Array.isArray(data.models)
              ? data.models.map((m) => String(m.name ?? "").replace(/^models\//, "").trim()).filter(Boolean)
              : [];
          sendJson(res, 200, {
            ok: true,
            latencyMs,
            modelCount: list.length,
            models: list.slice(0, 120),
          });
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            latencyMs: Date.now() - startedAt,
            models: [],
            error: (err as Error).message,
          });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim();
        const cursor = (parsedUrl.searchParams.get("cursor") ?? "").trim() || undefined;
        const sortRaw = (parsedUrl.searchParams.get("sort") ?? "").trim();
        const sort: ClawHubSortMode =
          sortRaw === "updated" || sortRaw === "stars" ? sortRaw : "downloads";
        try {
          const { skills, nextCursor } = await browseClawHubSkills(q, 24, { cursor, sort });
          sendJson(res, 200, { skills, nextCursor, source: "clawhub.ai" });
        } catch (err) {
          sendJson(res, 502, { skills: [], error: `ClawHub 市场请求失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub/detail") {
        const slug = (parsedUrl.searchParams.get("slug") ?? "").trim();
        const owner = (parsedUrl.searchParams.get("owner") ?? "").trim() || undefined;
        if (!slug) {
          sendJson(res, 400, { error: "slug is required" });
          return true;
        }
        try {
          const detail = await fetchClawHubSkillDetail(slug, owner);
          sendJson(res, 200, { detail });
        } catch (err) {
          sendJson(res, 502, { error: `获取 ClawHub 详情失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/clawhub/file") {
        const slug = (parsedUrl.searchParams.get("slug") ?? "").trim();
        const rel = (parsedUrl.searchParams.get("path") ?? "").trim();
        const owner = (parsedUrl.searchParams.get("owner") ?? "").trim() || undefined;
        if (!slug || !rel) {
          sendJson(res, 400, { error: "slug and path are required" });
          return true;
        }
        try {
          const content = await fetchClawHubSkillFile(slug, rel, owner);
          sendJson(res, 200, { path: rel, content });
        } catch (err) {
          sendJson(res, 502, { error: `读取技能文件失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/marketplace/clawhub/install") {
        const body = await readJsonBody(req);
        const slug = String(body.slug ?? "").trim();
        const owner = typeof body.owner === "string" && body.owner.trim() ? body.owner.trim() : undefined;
        const scope = body.scope === "project" ? "project" : "user";
        if (!slug) {
          sendJson(res, 400, { error: "slug is required" });
          return true;
        }
        try {
          const result = await installClawHubSkillBundle(slug, controller.config.workspaceRoot, scope, owner);
          controller.skillLoader.reload();
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          sendJson(res, 500, { error: `安装 ClawHub 技能失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/skills/detail") {
        const source = (parsedUrl.searchParams.get("source") ?? "").trim();
        const skillId = (parsedUrl.searchParams.get("skillId") ?? "").trim();
        const installs = Number(parsedUrl.searchParams.get("installs") ?? "0") || 0;
        if (!source || !skillId) {
          sendJson(res, 400, { error: "source and skillId are required" });
          return true;
        }
        try {
          const detail = await fetchSkillsShDetail(source, skillId, installs);
          sendJson(res, 200, { detail });
        } catch (err) {
          sendJson(res, 502, { error: (err as Error).message });
        }
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/skills") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim() || "agent";
        try {
          const r = await proxyFetch(
            `https://skills.sh/api/search?q=${encodeURIComponent(q)}&limit=24`,
            { signal: AbortSignal.timeout(8000) },
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data = (await r.json()) as {
            skills?: Array<{ id: string; source: string; skillId: string; name: string; installs?: number }>;
          };
          sendJson(res, 200, { skills: data.skills ?? [], source: "skills.sh" });
        } catch (err) {
          sendJson(res, 502, { skills: [], error: `Skills.sh 市场请求失败: ${(err as Error).message}` });
        }
        return true;
      }

      if (method === "POST" && pathname === "/api/marketplace/skills/install") {
        const body = await readJsonBody(req);
        const source = String(body.source ?? "").trim();
        const skillId = String(body.skillId ?? body.name ?? "").trim();
        const scope = body.scope === "project" ? "project" : "user";
        if (!source || !skillId || !/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(source)) {
          sendJson(res, 400, { error: "Invalid source or skillId" });
          return true;
        }
        const safeName = skillId.replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
        const candidates = [
          `https://raw.githubusercontent.com/${source}/main/skills/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/main/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/master/skills/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/master/${skillId}/SKILL.md`,
          `https://raw.githubusercontent.com/${source}/main/SKILL.md`,
        ];
        let content: string | null = null;
        for (const url of candidates) {
          try {
            const r = await proxyFetch(url, { signal: AbortSignal.timeout(8000) });
            if (r.ok) {
              const text = await r.text();
              if (text.trim().length > 10) {
                content = text;
                break;
              }
            }
          } catch {
            // try next candidate
          }
        }
        if (!content) {
          sendJson(res, 404, { error: `未能在 ${source} 找到 ${skillId}/SKILL.md` });
          return true;
        }
        const baseDir =
          scope === "project"
            ? path.join(controller.config.workspaceRoot, ".dancoder", "skills", safeName)
            : path.join(os.homedir(), ".dancoder", "skills", safeName);
        fs.mkdirSync(baseDir, { recursive: true });
        fs.writeFileSync(path.join(baseDir, "SKILL.md"), content, "utf8");
        controller.skillLoader.reload();
        sendJson(res, 200, { ok: true, name: safeName, filePath: path.join(baseDir, "SKILL.md") });
        return true;
      }

      if (method === "GET" && pathname === "/api/marketplace/mcp") {
        const q = (parsedUrl.searchParams.get("q") ?? "").trim();
        const initialCursor = (parsedUrl.searchParams.get("cursor") ?? "").trim();
        const typeFilter = (parsedUrl.searchParams.get("type") ?? "all").trim().toLowerCase(); // all | remote | package
        try {
          const seen = new Set<string>();
          const items: Array<{
            id: string;
            name: string;
            fullName?: string;
            desc: string;
            version: string;
            target: string;
            transport: "remote" | "package";
            websiteUrl?: string;
            envFields?: Array<{ key: string; label: string; placeholder: string; required?: boolean; secret?: boolean }>;
          }> = [];

          // v0.1 requires >= 3 chars for `search`; for 1-2 char queries fetch unfiltered and filter locally
          const useServerSearch = q.length >= 3;
          let cursor = initialCursor;
          let nextCursor: string | undefined;
          const maxFetches = typeFilter === "all" && (!q || useServerSearch) ? 1 : 3;

          for (let attempt = 0; attempt < maxFetches; attempt++) {
            const params = new URLSearchParams({ limit: "30" });
            if (useServerSearch) params.set("search", q);
            if (cursor) params.set("cursor", cursor);

            let r = await proxyFetch(`https://registry.modelcontextprotocol.io/v0.1/servers?${params.toString()}`, {
              signal: AbortSignal.timeout(8000),
            });
            if (!r.ok && (r.status === 404 || r.status === 422 || r.status >= 500)) {
              r = await proxyFetch(`https://registry.modelcontextprotocol.io/v0/servers?${params.toString()}`, {
                signal: AbortSignal.timeout(8000),
              });
            }
            if (!r.ok) throw new Error(`HTTP ${r.status}`);

            const data = (await r.json()) as {
              metadata?: { nextCursor?: string | null };
              servers?: Array<{
                server?: {
                  name?: string;
                  description?: string;
                  version?: string;
                  websiteUrl?: string;
                  remotes?: Array<{ type?: string; url?: string }>;
                  packages?: Array<{
                    registryType?: string;
                    identifier?: string;
                    environmentVariables?: Array<{ name?: string; description?: string; isRequired?: boolean; isSecret?: boolean }>;
                  }>;
                };
              }>;
            };

            const qLower = q.toLowerCase();
            for (const wrap of data.servers ?? []) {
              const s = wrap.server;
              if (!s?.name) continue;
              const shortName = s.name.split("/").pop() || s.name;
              if (seen.has(s.name)) continue;
              seen.add(s.name);
              const remoteUrl = s.remotes?.find((rm) => rm.url)?.url;
              const npmPkgObj = s.packages?.find((p) => p.registryType === "npm" && p.identifier);
              const pypiPkgObj = s.packages?.find((p) => p.registryType === "pypi" && p.identifier);
              const ociPkgObj = s.packages?.find((p) => (p.registryType === "oci" || p.registryType === "docker") && p.identifier);
              const chosenPkg = npmPkgObj ?? pypiPkgObj ?? ociPkgObj;
              const pkgTarget = npmPkgObj?.identifier
                ? `npx -y ${npmPkgObj.identifier}`
                : pypiPkgObj?.identifier
                  ? `uvx ${pypiPkgObj.identifier}`
                  : ociPkgObj?.identifier
                    ? `docker run -i --rm ${ociPkgObj.identifier}`
                    : "";
              const transport: "remote" | "package" | null = remoteUrl
                ? "remote"
                : pkgTarget
                  ? "package"
                  : null;
              if (!transport) continue;
              if (typeFilter === "remote" && transport !== "remote") continue;
              if (typeFilter === "package" && transport !== "package") continue;

              const target = transport === "remote" ? remoteUrl! : pkgTarget;
              const desc = s.description || s.name;
              if (q && !useServerSearch) {
                if (
                  !shortName.toLowerCase().includes(qLower) &&
                  !s.name.toLowerCase().includes(qLower) &&
                  !desc.toLowerCase().includes(qLower)
                ) {
                  continue;
                }
              }

              const envFields = (chosenPkg?.environmentVariables ?? [])
                .filter((e) => e.name)
                .map((e) => ({
                  key: e.name!,
                  label: e.name!,
                  placeholder: e.description || `请输入 ${e.name}`,
                  required: Boolean(e.isRequired),
                  secret: e.isSecret !== false,
                }));

              items.push({
                id: s.name.replace(/[^a-zA-Z0-9_-]/g, "-"),
                name: shortName,
                fullName: s.name,
                desc,
                version: s.version || "",
                target,
                transport,
                websiteUrl: s.websiteUrl,
                envFields: envFields.length > 0 ? envFields : undefined,
              });
            }

            nextCursor =
              typeof data.metadata?.nextCursor === "string" && data.metadata.nextCursor
                ? data.metadata.nextCursor
                : undefined;
            if (!nextCursor || items.length >= 18) break;
            cursor = nextCursor;
          }

          sendJson(res, 200, { servers: items, nextCursor, source: "registry.modelcontextprotocol.io" });
        } catch (err) {
          sendJson(res, 502, { servers: [], error: `官方 MCP Registry 请求失败: ${(err as Error).message}` });
        }
        return true;
      }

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
