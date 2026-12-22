import path from "node:path";
import type { DanCoderConfig, LLMProvider, PermissionMode, SandboxBackend } from "../contracts/types.js";
import type { AgentEventBus } from "../core/eventBus.js";
import {
  collectAssistantStep,
  ContextLengthExceededError,
  isFallbackEligibleError,
  isRetryableStreamError,
} from "../core/llmProvider.js";
import { trimWorkflowMessages } from "../core/contextRecovery.js";
import { sleepWithAbort } from "../core/reactRecovery.js";
import { createBuiltinTools } from "../tools/builtinTools.js";
import { FileStateTracker } from "../tools/fileStateTracker.js";
import { HookEngine } from "../tools/hookEngine.js";
import { createImageGenTool } from "../tools/imageGenTool.js";
import { PermissionGate } from "../tools/permissionGate.js";
import { createSandboxBackend, isCatastrophicCommand } from "../tools/sandbox.js";
import { ToolPipeline } from "../tools/toolPipeline.js";
import { AcpHarnessManager } from "../extensions/acpHarnessManager.js";
import { formatAdversarialReviewMarkdown, type AdversarialReviewReport } from "../extensions/adversarialReview.js";

export interface AcpHarnessFactoryHost {
  getConfig: () => DanCoderConfig;
  getProvider: () => LLMProvider;
  getSessionId: () => string;
  getToolPipeline: () => ToolPipeline;
  getSandbox: () => SandboxBackend;
  getEventBus: () => AgentEventBus;
  getPermissionGate?: () => PermissionGate;
  getHookEngine?: () => HookEngine;
  buildProviderFromParams: (params: {
    apiKey: string;
    baseUrl: string;
    protocol?: DanCoderConfig["protocol"];
    apiVersion?: string;
    proxyMode?: DanCoderConfig["proxyMode"];
    proxyUrl?: string;
  }) => LLMProvider;
  runAdversarialReview: (opts?: {
    mode?: "review" | "ultrareview";
    target?: string;
    staged?: boolean;
  }) => Promise<AdversarialReviewReport>;
}

export function createAcpHarnessManagerForController(
  workspaceRoot: string,
  host: AcpHarnessFactoryHost,
): AcpHarnessManager {
  const initCfg = host.getConfig();
  return new AcpHarnessManager(
    workspaceRoot,
    initCfg.acpAgents ?? [],
    async (prompt, abortSignal, opts) => {
      const cfg = host.getConfig();
      let targetProvider: LLMProvider = host.getProvider();
      let targetModel = opts?.model?.trim() || cfg.model;

      const wantedProviderName = opts?.provider?.trim();
      if (wantedProviderName) {
        const matched = (cfg.providers ?? []).find((p) => p.name === wantedProviderName);
        if (matched && matched.apiKey && matched.baseUrl) {
          targetProvider = host.buildProviderFromParams({
            apiKey: matched.apiKey,
            baseUrl: matched.baseUrl,
            protocol: matched.protocol,
            apiVersion: matched.apiVersion,
            proxyMode: matched.proxyMode ?? cfg.proxyMode,
            proxyUrl: matched.proxyUrl ?? cfg.proxyUrl,
          });
          if (!opts?.model?.trim()) {
            targetModel = matched.defaultModel || cfg.model;
          }
        }
      }

      const isPureChat = opts?.permissionMode === "chat";
      const isReadOnly = opts?.permissionMode === "readonly";
      const effectiveCwd = opts?.cwd?.trim() ? path.resolve(opts.cwd.trim()) : path.resolve(workspaceRoot);
      const needsScopedPipeline =
        !isPureChat &&
        (effectiveCwd.toLowerCase() !== path.resolve(workspaceRoot).toLowerCase() ||
          opts?.permissionMode === "auto" ||
          opts?.permissionMode === "workspace-write");
      let toolPipeline = host.getToolPipeline();
      let scopedSandbox: SandboxBackend | null = null;
      try {
        if (needsScopedPipeline) {
          const scopedPermMode: PermissionMode =
            opts?.permissionMode === "auto"
              ? "bypass"
              : opts?.permissionMode === "workspace-write"
                ? "auto-edit"
                : isReadOnly
                  ? "plan"
                  : cfg.permissionMode;
          const scopedCfg: DanCoderConfig = { ...cfg, workspaceRoot: effectiveCwd, permissionMode: scopedPermMode };
          scopedSandbox = createSandboxBackend(scopedCfg);
          const scopedGate = new PermissionGate(scopedPermMode, host.getEventBus(), cfg.permissions);
          const scopedTools = [
            ...createBuiltinTools({ fileStateTracker: new FileStateTracker() }),
            createImageGenTool(() => scopedCfg),
          ];
          toolPipeline = new ToolPipeline(
            scopedCfg,
            scopedTools,
            new HookEngine(effectiveCwd),
            scopedGate,
            scopedSandbox,
            host.getEventBus(),
            () => cfg.sessionsDir,
            () => host.getSessionId(),
          );
        }
      const allowedToolDefs = isPureChat
        ? []
        : toolPipeline.listTools().filter((t) => {
            if (t.deferred) return false;
            if (t.name.startsWith("run_acp_") || t.name === "delegate_subagent") return false;
            return isReadOnly ? Boolean(t.readOnly) : true;
          });
      const toolSchemas = allowedToolDefs.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.jsonSchema ?? { type: "object", properties: {} },
      }));

      const messages: Array<{
        role: "user" | "assistant" | "tool";
        content: string;
        images?: Array<{ path: string; mimeType: string; dataUrl: string }>;
        toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
        toolCallId?: string;
      }> = [
        {
          role: "user",
          content: !isPureChat && opts?.cwd ? `[工作目录] ${opts.cwd}\n\n${prompt}` : prompt,
          images: opts?.images && opts.images.length > 0 ? opts.images : undefined,
        },
      ];

      const defaultMaxSteps = isPureChat ? 1 : isReadOnly ? 12 : 24;
      const maxSteps =
        typeof opts?.maxSteps === "number" && Number.isFinite(opts.maxSteps)
          ? Math.max(1, Math.min(60, Math.floor(opts.maxSteps)))
          : defaultMaxSteps;
      const cacheKey = `wf_${host.getSessionId()}_${opts?.cwd ? path.basename(opts.cwd) : "root"}`;
      let activeModel = targetModel;
      let lastText = "";
      let hitStepLimitWithTools = false;
      let executedSteps = 0;
      let totalToolCalls = 0;
      let totalToolErrors = 0;
      let firstTtftMs: number | undefined;
      const totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
      const callFailCounts = new Map<string, number>();
      let lastCallSig = "";
      let repeatCallSigCount = 0;

      const addStepUsage = (u?: { promptTokens: number; completionTokens: number; totalTokens: number; cachedTokens?: number }) => {
        if (!u) return;
        totalUsage.promptTokens += u.promptTokens || 0;
        totalUsage.completionTokens += u.completionTokens || 0;
        totalUsage.totalTokens += u.totalTokens || 0;
        totalUsage.cachedTokens += u.cachedTokens || 0;
      };

      const runStreamWithRecovery = async (
        prefix: string,
        tools: typeof toolSchemas,
        stepIdx: number,
      ) => {
        const callStart = Date.now();
        let firstTokenAt: number | undefined;
        let stallRetries = 0;
        for (;;) {
          try {
            const step = await collectAssistantStep(
              targetProvider.stream({
                model: activeModel,
                reasoningEffort: cfg.reasoningEffort,
                stablePrefix: prefix,
                messages,
                tools,
                promptCacheKey: cacheKey,
                abortSignal,
              }),
              {
                onText: (d) => {
                  if (d && firstTokenAt === undefined) firstTokenAt = Date.now();
                },
                onThinking: (d) => {
                  if (d && firstTokenAt === undefined) firstTokenAt = Date.now();
                },
              },
              abortSignal,
            );
            if (firstTtftMs === undefined && firstTokenAt !== undefined) {
              firstTtftMs = firstTokenAt - callStart;
            }
            addStepUsage(step.usage);
            return step;
          } catch (err) {
            if (abortSignal?.aborted) throw err;
            const errMsg = err instanceof Error ? err.message : String(err);
            // 1. Vision unsupported fallback
            if (
              stepIdx === 0 &&
              messages[0]?.images?.length &&
              /400|415|image|vision|multimodal|unsupported|not support/i.test(errMsg)
            ) {
              opts?.onProgress?.("当前模型不支持视觉图片输入，已自动降级为纯文本重试...");
              delete messages[0].images;
              continue;
            }
            // 2. Context overflow recovery via deterministic trim
            if (err instanceof ContextLengthExceededError && trimWorkflowMessages(messages, 60_000)) {
              opts?.onProgress?.("节点上下文超限，已自动裁剪早期工具输出并重试...");
              continue;
            }
            // 3. Mid-stream stall / transient drop retry (up to 2x)
            if (stallRetries < 2 && isRetryableStreamError(err)) {
              stallRetries += 1;
              opts?.onProgress?.(`流式响应超时/中断，正在自动重试（第 ${stallRetries}/2 次）...`);
              await sleepWithAbort(1500 * stallRetries, abortSignal);
              continue;
            }
            // 4. Configured fallbackModel failover
            const fb = (cfg.fallbackModel || "").trim();
            if (fb && fb !== activeModel && isFallbackEligibleError(err)) {
              opts?.onProgress?.(`模型「${activeModel}」异常，已自动降级为备用模型「${fb}」...`);
              activeModel = fb;
              stallRetries = 0;
              continue;
            }
            throw err;
          }
        }
      };

      const stablePrefix = isPureChat
        ? "You are DanCoder executing a PURE-REASONING node (no tools attached) inside a workflow. Answer directly, concisely, and accurately based solely on the provided prompt, attached images (if any), and context."
        : isReadOnly
          ? "You are DanCoder executing a READ-ONLY node inside a multi-harness ACP workflow. Use read-only tools to inspect real files before answering. Do not modify files."
          : "You are DanCoder executing a WORKSPACE-WRITE node inside a multi-harness ACP workflow. Use file/edit/shell tools to actually implement and verify changes rather than only describing them.";

      for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
        if (abortSignal?.aborted) break;
        trimWorkflowMessages(messages, 140_000);
        opts?.onProgress?.(
          isPureChat
            ? `纯推理生成中 (${activeModel}${messages[0]?.images?.length ? ` · 含 ${messages[0].images.length} 张图` : ""})...`
            : `第 ${stepIdx + 1}/${maxSteps} 步：模型思考中 (${activeModel})...`,
        );
        const step = await runStreamWithRecovery(stablePrefix, toolSchemas, stepIdx);
        executedSteps += 1;
        if (step.text.trim()) lastText = step.text.trim();
        if (step.aborted || abortSignal?.aborted) break;
        if (!step.toolCalls || step.toolCalls.length === 0) {
          opts?.onProgress?.(`第 ${stepIdx + 1} 步：已生成节点结论`);
          break;
        }
        const toolSummary = step.toolCalls
          .map((tc) => {
            const argVal =
              (tc.arguments?.path as string) ||
              (tc.arguments?.filePath as string) ||
              (tc.arguments?.command as string) ||
              (tc.arguments?.query as string) ||
              (tc.arguments?.pattern as string) ||
              "";
            return argVal ? `${tc.name}(${String(argVal).slice(0, 32)})` : tc.name;
          })
          .join("、");
        opts?.onProgress?.(`调用工具：${toolSummary}`);
        messages.push({
          role: "assistant",
          content: step.text || "",
          toolCalls: step.toolCalls,
        });
        const batch = await toolPipeline.executeBatch({
          turnId: `wf_node_${Date.now()}_${stepIdx}`,
          step: stepIdx + 1,
          calls: step.toolCalls,
          abortSignal,
        });
        const okCnt = batch.results.filter((r) => !r.isError).length;
        totalToolCalls += batch.results.length;
        totalToolErrors += batch.results.length - okCnt;
        opts?.onProgress?.(`工具完成：${okCnt}/${batch.results.length} 成功，继续推理...`);

        let repeatedFailureTripped = false;
        for (let i = 0; i < batch.results.length; i += 1) {
          const res = batch.results[i];
          const tc = step.toolCalls[i];
          const callKey = tc ? `${tc.name}:${JSON.stringify(tc.arguments ?? {})}` : res.callId;
          if (res.isError) {
            const c = (callFailCounts.get(callKey) ?? 0) + 1;
            callFailCounts.set(callKey, c);
            if (c >= 2) repeatedFailureTripped = true;
          } else {
            callFailCounts.delete(callKey);
          }
          messages.push({
            role: "tool",
            toolCallId: res.callId,
            content: (res.content || "").slice(0, 6000),
          });
        }
        const batchSig = step.toolCalls.map((tc) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`).join("|");
        if (batchSig === lastCallSig) {
          repeatCallSigCount += 1;
        } else {
          lastCallSig = batchSig;
          repeatCallSigCount = 1;
        }
        if (repeatedFailureTripped || repeatCallSigCount >= 3) {
          messages.push({
            role: "user",
            content:
              "注意：检测到重复调用相同工具或连续失败。请立刻更换排查/修改策略，不要重复相同的无效调用；如已完成或无法继续，请直接输出当前结论。",
          });
          repeatCallSigCount = 0;
        }
        if (stepIdx === maxSteps - 1) {
          hitStepLimitWithTools = true;
        }
      }
      if (hitStepLimitWithTools && !abortSignal?.aborted) {
        opts?.onProgress?.("正在整理最终交付结论...");
        messages.push({
          role: "user",
          content:
            "工具调用已达到本节点步数上限。请不再调用任何工具，直接基于以上已收集的所有真实信息，输出完整、清晰、结构化的最终结论。",
        });
        const finalStep = await runStreamWithRecovery(
          "You are finalizing a workflow node. Synthesize all gathered tool results into a complete, actionable final answer without calling tools.",
          [],
          maxSteps,
        );
        executedSteps += 1;
        if (finalStep.text.trim()) lastText = finalStep.text.trim();
      }
        return {
          text: lastText,
          sessionId: host.getSessionId(),
          aborted: Boolean(abortSignal?.aborted),
          usage: totalUsage.totalTokens > 0 ? totalUsage : undefined,
          steps: executedSteps,
          toolCalls: totalToolCalls,
          toolErrors: totalToolErrors,
          model: activeModel,
          provider: opts?.provider || cfg.protocol || "default",
          ttftMs: firstTtftMs,
        };
      } finally {
        scopedSandbox?.dispose?.();
      }
    },
    {
      runTool: async (toolName, args, abortSignal) => {
        const toolDef = host.getToolPipeline().listTools().find((t) => t.name === toolName);
        if (!toolDef) {
          return { ok: false, output: `Tool "${toolName}" is not registered.` };
        }
        const parsed = toolDef.schema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            output: `Invalid arguments for "${toolName}": ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
          };
        }
        let effectiveArgs = parsed.data as Record<string, unknown>;
        if (
          toolName === "run_shell" &&
          typeof effectiveArgs.command === "string" &&
          isCatastrophicCommand(effectiveArgs.command)
        ) {
          return { ok: false, output: "Blocked catastrophic command by security policy." };
        }
        const hookEngine = host.getHookEngine?.();
        let hookPermission: { decision: "allow" | "ask"; reason?: string } | undefined;
        if (hookEngine) {
          const preHook = await hookEngine.runPreToolUse(toolName, effectiveArgs, abortSignal);
          if (preHook.action === "block") {
            return { ok: false, output: preHook.reason ?? `Blocked by PreToolUse hook for "${toolName}".` };
          }
          if (preHook.modifiedArgs) {
            const reparsed = toolDef.schema.safeParse(preHook.modifiedArgs);
            if (!reparsed.success) {
              return {
                ok: false,
                output: `PreToolUse hook returned invalid arguments for "${toolName}".`,
              };
            }
            effectiveArgs = reparsed.data as Record<string, unknown>;
            if (
              toolName === "run_shell" &&
              typeof effectiveArgs.command === "string" &&
              isCatastrophicCommand(effectiveArgs.command)
            ) {
              return { ok: false, output: "Blocked catastrophic command by security policy." };
            }
          }
          if (preHook.permissionDecision === "deny") {
            return {
              ok: false,
              output: preHook.permissionDecisionReason ?? `Permission denied by PreToolUse hook for "${toolName}".`,
            };
          }
          if (preHook.permissionDecision === "allow" || preHook.permissionDecision === "ask") {
            hookPermission = {
              decision: preHook.permissionDecision,
              reason: preHook.permissionDecisionReason,
            };
          }
        }
        const permissionGate = host.getPermissionGate?.();
        if (permissionGate) {
          const decision = await permissionGate.authorize(
            { id: `wf_tool_${Date.now()}`, name: toolName, arguments: effectiveArgs },
            toolDef,
            effectiveArgs,
            abortSignal,
            hookPermission,
          );
          if (decision.decision === "deny") {
            return {
              ok: false,
              output: decision.reason ?? `Permission denied for tool "${toolName}".`,
            };
          }
        }
        try {
          const res = await toolDef.execute(effectiveArgs, {
            workspaceRoot: host.getConfig().workspaceRoot,
            sessionId: host.getSessionId(),
            sandbox: host.getSandbox(),
            abortSignal,
          });
          if (hookEngine) {
            await hookEngine.runPostToolUse(toolName, effectiveArgs, res.output, Boolean(res.isError), abortSignal);
          }
          return { ok: !res.isError, output: res.output };
        } catch (err) {
          const errMsg = (err as Error).message || String(err);
          if (hookEngine) {
            await hookEngine.runPostToolUseFailure(
              toolName,
              effectiveArgs,
              errMsg,
              Boolean(abortSignal?.aborted),
              abortSignal,
            );
          }
          return { ok: false, output: errMsg };
        }
      },
      runReview: async (opts) => {
        const report = await host.runAdversarialReview({
          mode: "review",
          target: opts.ref,
          staged: opts.staged,
        });
        return { ok: true, markdown: formatAdversarialReviewMarkdown(report) };
      },
      resolveProviderCredentials: (providerName) => {
        const cfg = host.getConfig();
        const wanted = providerName?.trim();
        if (wanted) {
          const matched = (cfg.providers ?? []).find((p) => p.name === wanted);
          if (matched && matched.apiKey && matched.baseUrl) {
            return {
              name: matched.name,
              apiKey: matched.apiKey,
              baseUrl: matched.baseUrl,
              defaultModel: matched.defaultModel,
              protocol: matched.protocol,
            };
          }
        }
        if (cfg.apiKey && cfg.baseUrl) {
          return {
            name: "default",
            apiKey: cfg.apiKey,
            baseUrl: cfg.baseUrl,
            defaultModel: cfg.model,
            protocol: cfg.protocol,
          };
        }
        return null;
      },
      getPermissionGate: () => host.getPermissionGate?.(),
      onProgressBroadcast: (ev) => {
        host.getEventBus().emit({
          type: "workflow_progress",
          event: ev as unknown as Record<string, unknown>,
        });
      },
    },
  );
}
