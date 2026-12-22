import dns from "node:dns/promises";
import net from "node:net";
import { isCatastrophicCommand } from "../../tools/sandbox.js";
import type { NodeExecutorRegistry } from "../executorRegistry.js";
import { budgetTextValue, isBlockedPrivateHost, renderNodePrompt } from "../templateResolver.js";
import type { AcpHarnessHooks } from "../types.js";
import { runShellCommand } from "../workspaceGit.js";

const MAX_HTTP_BODY_BYTES = 1024 * 1024;
const SENSITIVE_REDIRECT_HEADERS = new Set(["authorization", "cookie", "proxy-authorization"]);

async function assertPublicHostOrAllowed(hostname: string, allowLocal: boolean): Promise<void> {
  if (allowLocal) return;
  if (isBlockedPrivateHost(hostname)) {
    throw new Error(`HTTP 节点默认拦截内网/本机地址 (${hostname})，如需调试请开启「允许本机/内网」`);
  }
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(bareHost)) return;
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(bareHost, { all: true, verbatim: true });
  } catch (err) {
    throw new Error(`HTTP 节点 DNS 解析失败 (${hostname}): ${(err as Error).message}`);
  }
  if (!records || records.length === 0) {
    throw new Error(`HTTP 节点无法解析主机地址：${hostname}`);
  }
  for (const rec of records) {
    if (isBlockedPrivateHost(rec.address)) {
      throw new Error(`HTTP 节点拦截解析到内网/本机 IP (${rec.address}) 的域名 (${hostname})`);
    }
  }
}

async function readResponseTextCapped(resp: Response, maxBytes = MAX_HTTP_BODY_BYTES): Promise<string> {
  if (!resp.body) {
    const fallback = await resp.text();
    return fallback.length > maxBytes ? `${fallback.slice(0, maxBytes)}\n...[响应体超过 1MB 已截断]` : fallback;
  }
  const reader = resp.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining));
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks).toString("utf8");
  return truncated ? `${merged}\n...[响应体超过 1MB 已截断]` : merged;
}

export interface IoExecutorDeps {
  resolveNodeCwd: (rawCwd?: string) => string;
  hooks?: AcpHarnessHooks;
}

export function registerIoExecutors(registry: NodeExecutorRegistry, host: IoExecutorDeps): void {
  registry.register("shell", async (ctx) => {
    const cmdTemplate = (ctx.node.shellCommand ?? ctx.node.promptTemplate ?? "").trim();
    if (!cmdTemplate) throw new Error("Shell 节点未配置执行命令");
    const renderedCmd = renderNodePrompt(cmdTemplate, ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra);
    if (isCatastrophicCommand(renderedCmd)) {
      throw new Error("Shell 节点命令命中高危防护规则，已拦截执行");
    }
    const cwd = host.resolveNodeCwd(ctx.node.cwd);
    ctx.setRenderedInput(`$ ${renderedCmd}\n(工作目录: ${cwd})`);
    const res = await runShellCommand(renderedCmd, {
      cwd,
      workspaceRoot: ctx.sysContext.workspace,
      allowedRoots: [ctx.sysContext.workspace, cwd],
      permissionGate: host.hooks?.getPermissionGate?.(),
      source: "workflow",
      timeoutMs: ctx.node.timeoutMs ?? 120_000,
      abortSignal: ctx.abortSignal,
    });
    const combined = [
      `$ ${renderedCmd}  (cwd: ${cwd}, exit: ${res.exitCode})`,
      res.stdout ? `\n[stdout]\n${res.stdout}` : "",
      res.stderr ? `\n[stderr]\n${res.stderr}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    if (res.exitCode !== 0 && !ctx.node.continueOnError) {
      throw new Error(`命令退出码 ${res.exitCode}\n${combined.slice(0, 1500)}`);
    }
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "shell",
      status: res.exitCode === 0 ? "done" : "error",
      output: combined,
      error: res.exitCode === 0 ? undefined : `命令退出码 ${res.exitCode}`,
      outputs: {
        exit_code: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        passed: res.exitCode === 0,
        text: combined,
        isSuccess: res.exitCode === 0,
        errorBody: res.exitCode === 0 ? "" : res.stderr || combined.slice(0, 1000),
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("image_gen", async (ctx) => {
    if (!host.hooks?.runTool) {
      throw new Error("当前运行环境未挂载工具执行器（localToolRunner），无法调用图片生成");
    }
    const renderedPrompt =
      renderNodePrompt(
        ctx.node.promptTemplate || ctx.node.contextVariable || "{{prev_output}}",
        ctx.goal,
        ctx.outputsById,
        ctx.deps,
        ctx.renderExtra,
      ).trim() || ctx.goal;
    const renderedOutPath = ctx.node.imageOutputPath?.trim()
      ? renderNodePrompt(ctx.node.imageOutputPath.trim(), ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra).trim()
      : undefined;
    const size = ctx.node.imageSize?.trim()
      ? renderNodePrompt(ctx.node.imageSize.trim(), ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra).trim() || "1024x1024"
      : "1024x1024";
    ctx.setRenderedInput(
      `提示词：${renderedPrompt}\n尺寸：${size}${renderedOutPath ? `\n保存路径：${renderedOutPath}` : ""}`,
    );
    ctx.emitProgress(`调用生图工具 (${size})...`);
    const toolArgs: Record<string, unknown> = { prompt: renderedPrompt, size };
    if (renderedOutPath) toolArgs.output_path = renderedOutPath;
    const res = await host.hooks.runTool("generate_image", toolArgs, ctx.abortSignal);
    if (!res.ok) {
      throw new Error(res.output || "图片生成失败");
    }
    const mdImgMatch = /!\[[^\]]*\]\(([^)]+)\)/.exec(res.output);
    const pathMatch = /(?:saved to|已保存至|路径[:：])\s*`?([^\s`)\n]+\.(?:png|jpg|jpeg|webp))`?/i.exec(res.output);
    const imagePath = (mdImgMatch?.[1] || pathMatch?.[1] || renderedOutPath || "").trim();
    const markdown = mdImgMatch?.[0] || (imagePath ? `![${ctx.node.name}](${imagePath})` : res.output);
    ctx.emitProgress(imagePath ? `生图完成：${imagePath}` : "生图完成");
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "image_gen",
      status: "done",
      output: res.output,
      outputs: {
        image_path: imagePath,
        markdown,
        text: res.output,
        prompt: renderedPrompt,
        changed_files: imagePath ? [imagePath] : [],
        isSuccess: true,
        errorBody: "",
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("tool", async (ctx) => {
    const toolName = (ctx.node.toolName ?? "").trim();
    if (!toolName) throw new Error("Tool / MCP 节点未选择要调用的工具名称");
    if (!host.hooks?.runTool) {
      throw new Error("当前运行环境未挂载工具执行器（localToolRunner）");
    }
    const rawArgs = (ctx.node.toolArgsJson ?? "{}").trim() || "{}";
    let parsedArgs: Record<string, unknown>;
    try {
      const p = JSON.parse(rawArgs);
      if (!p || typeof p !== "object" || Array.isArray(p)) {
        throw new Error("工具参数必须是 JSON 对象");
      }
      const renderDeep = (val: unknown): unknown => {
        if (typeof val === "string") {
          return renderNodePrompt(val, ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra);
        }
        if (Array.isArray(val)) return val.map(renderDeep);
        if (val && typeof val === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            out[k] = renderDeep(v);
          }
          return out;
        }
        return val;
      };
      parsedArgs = renderDeep(p) as Record<string, unknown>;
    } catch (e) {
      throw new Error(`工具参数 JSON 解析失败：${(e as Error).message}`);
    }
    ctx.setRenderedInput(`${toolName}(${JSON.stringify(parsedArgs, null, 2)})`);
    const res = await host.hooks.runTool(toolName, parsedArgs, ctx.abortSignal);
    if (!res.ok) {
      throw new Error(res.output || `工具 ${toolName} 执行失败`);
    }
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: `tool:${toolName}`,
      status: "done",
      output: res.output,
      outputs: {
        output: res.output,
        text: res.output,
        ok: res.ok,
        isSuccess: res.ok,
        errorBody: res.ok ? "" : res.output,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("review", async (ctx) => {
    if (!host.hooks?.runReview) {
      throw new Error("当前运行环境未挂载对抗代码审查执行器");
    }
    const res = await host.hooks.runReview({
      ref: ctx.node.reviewRef?.trim() || undefined,
      staged: Boolean(ctx.node.reviewStaged),
      abortSignal: ctx.abortSignal,
    });
    if (!res.ok) {
      throw new Error(res.markdown || "对抗代码审查执行失败");
    }
    const issueMatches = res.markdown.match(
      /(?:^|\n)\s*(?:[-*]|\d+\.)\s*(?:\*\*\[?(?:P0|P1|P2|高危|中危|严重|问题|缺陷|Bug))/gi,
    );
    const issueCount = issueMatches ? issueMatches.length : 0;
    ctx.setRenderedInput(`reviewRef=${ctx.node.reviewRef || "(当前工作区)"} · staged=${Boolean(ctx.node.reviewStaged)}`);
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "review",
      status: "done",
      output: res.markdown,
      outputs: {
        report: res.markdown,
        text: res.markdown,
        passed: issueCount === 0,
        issue_count: issueCount,
        isSuccess: true,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("http", async (ctx) => {
    const method = (ctx.node.httpMethod ?? "POST").toUpperCase();
    const renderedUrl = renderNodePrompt(ctx.node.httpUrl || "", ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra).trim();
    if (!renderedUrl) throw new Error("HTTP 节点未配置请求 URL");
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(renderedUrl);
    } catch {
      throw new Error(`HTTP 节点 URL 格式无效：${renderedUrl}`);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`HTTP 节点仅支持 http/https 协议，不支持：${parsedUrl.protocol}`);
    }
    const allowLocal = Boolean(ctx.node.httpAllowLocal);
    await assertPublicHostOrAllowed(parsedUrl.hostname, allowLocal);
    const headers: Record<string, string> = {};
    if (ctx.node.httpHeadersJson?.trim()) {
      const renderedHeaders = renderNodePrompt(ctx.node.httpHeadersJson, ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra);
      const parsed = JSON.parse(renderedHeaders);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) headers[k] = String(v ?? "");
      }
    }
    const renderedBody =
      method !== "GET" && method !== "HEAD" && (ctx.node.httpBodyTemplate?.trim() || ctx.node.promptTemplate?.trim())
        ? renderNodePrompt(ctx.node.httpBodyTemplate || ctx.node.promptTemplate || "", ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra)
        : undefined;
    if (renderedBody !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      const trimmed = renderedBody.trim();
      headers["Content-Type"] =
        trimmed.startsWith("{") || trimmed.startsWith("[") ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";
    }
    ctx.setRenderedInput(`${method} ${renderedUrl}${renderedBody ? `\n\n${renderedBody}` : ""}`);
    ctx.emitProgress(`发送 ${method} 请求至 ${parsedUrl.host}...`);
    const timeoutMs = Math.max(1000, Math.min(60_000, ctx.node.timeoutMs ?? 15_000));
    const reqAbort = new AbortController();
    const onOuterAbort = () => reqAbort.abort();
    ctx.abortSignal?.addEventListener("abort", onOuterAbort, { once: true });
    const timer = setTimeout(() => reqAbort.abort(), timeoutMs);
    try {
      let currentUrl = renderedUrl;
      let prevOrigin = parsedUrl.origin;
      let hopHeaders: Record<string, string> = { ...headers };
      let resp: Response | null = null;
      for (let hop = 0; hop <= 5; hop += 1) {
        const hopUrl = new URL(currentUrl);
        if (hopUrl.protocol !== "http:" && hopUrl.protocol !== "https:") {
          throw new Error(`HTTP 重定向协议非法：${hopUrl.protocol}`);
        }
        if (hop > 0) {
          await assertPublicHostOrAllowed(hopUrl.hostname, allowLocal);
          if (hopUrl.origin !== prevOrigin) {
            for (const k of Object.keys(hopHeaders)) {
              if (SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) delete hopHeaders[k];
            }
          }
          prevOrigin = hopUrl.origin;
        }
        resp = await fetch(currentUrl, {
          method: hop === 0 ? method : "GET",
          headers: hopHeaders,
          body: hop === 0 ? renderedBody : undefined,
          redirect: "manual",
          signal: reqAbort.signal,
        });
        if (resp.status >= 300 && resp.status < 400) {
          const loc = resp.headers.get("location");
          if (!loc) break;
          if (hop === 5) throw new Error("HTTP 节点重定向次数超过上限 (5)");
          await resp.body?.cancel().catch(() => {});
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        }
        break;
      }
      if (!resp) throw new Error("HTTP 请求未收到响应");
      const rawText = await readResponseTextCapped(resp, MAX_HTTP_BODY_BYTES);
      const bodyClipped = rawText.length > 16_000 ? budgetTextValue(rawText, 16_000) : rawText;
      const ok = resp.status >= 200 && resp.status < 300;
      if (!ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText}: ${bodyClipped.slice(0, 400)}`);
      }
      ctx.emitProgress(`HTTP ${resp.status} 成功 (${rawText.length} chars)`);
      return {
        nodeId: ctx.node.id,
        name: ctx.node.name,
        agent: "http",
        status: "done",
        output: bodyClipped || `HTTP ${resp.status} OK`,
        outputs: {
          status_code: resp.status,
          body: bodyClipped,
          text: bodyClipped || `HTTP ${resp.status} OK`,
          ok,
          isSuccess: ok,
          errorBody: "",
        },
        durationMs: Date.now() - ctx.nodeStart,
      };
    } finally {
      clearTimeout(timer);
      ctx.abortSignal?.removeEventListener("abort", onOuterAbort);
    }
  });
}
