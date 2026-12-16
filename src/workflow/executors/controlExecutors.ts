import fs from "node:fs";
import path from "node:path";
import type { NodeExecutorRegistry } from "../executorRegistry.js";
import { renderNodePrompt } from "../templateResolver.js";

export interface ControlExecutorDeps {
  workspaceRoot: string;
}

export function registerControlExecutors(registry: NodeExecutorRegistry, depsHost: ControlExecutorDeps): void {
  registry.register("start", async (ctx) => {
    const entries = Object.entries(ctx.inputs ?? {}).filter(([, v]) => String(v ?? "").trim() !== "");
    const filesList = ctx.sysContext.files ?? [];
    const summary = [
      `目标：${ctx.goal}`,
      ...entries.map(([k, v]) => `- ${k}: ${v}`),
      ...(filesList.length > 0 ? [`- 附带文件: ${filesList.join(", ")}`] : []),
    ].join("\n");
    ctx.setRenderedInput(summary);
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "start",
      status: "done",
      output: summary,
      outputs: {
        goal: ctx.goal,
        workspace: ctx.sysContext.workspace,
        branch: ctx.sysContext.branch,
        changed_files: ctx.sysContext.changedFiles,
        files: ctx.sysContext.files ?? [],
        ...(ctx.inputs ?? {}),
        isSuccess: true,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("merge", async (ctx) => {
    const strategy = ctx.node.mergeStrategy ?? "concat";
    const available = ctx.deps
      .filter((d) => ctx.outputsById.has(d))
      .map((d) => ({ id: d, text: ctx.outputsById.get(d) ?? "" }));
    ctx.setRenderedInput(
      `合并策略：${strategy}\n收到 ${available.length} 路上游输出：${available.map((a) => a.id).join(", ") || "(无)"}`,
    );
    let merged = "";
    if (strategy === "first_success") {
      const firstOk = available.find(
        (item) =>
          ctx.structuredOutputsById.get(item.id)?.isSuccess !== false &&
          !item.text.startsWith("FAIL:"),
      );
      merged = (firstOk ?? available[0])?.text ?? "";
    } else if (strategy === "json") {
      const obj: Record<string, string> = {};
      for (const item of available) obj[item.id] = item.text;
      merged = JSON.stringify(obj, null, 2);
    } else {
      merged = available.map((item) => `### [${item.id}]\n${item.text}`).join("\n\n---\n\n");
    }
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "merge",
      status: "done",
      output: merged,
      outputs: {
        text: merged,
        branch_count: available.length,
        isSuccess: true,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("end", async (ctx) => {
    const tpl = (ctx.node.promptTemplate ?? "").trim() || ctx.node.contextVariable?.trim() || "{{prev_output}}";
    const finalOutput = renderNodePrompt(tpl, ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra);
    ctx.setRenderedInput(finalOutput);
    let fileNote = "";
    const outRel = (ctx.node.outputFilePath ?? "").trim();
    if (outRel) {
      const targetPath = path.resolve(depsHost.workspaceRoot, outRel);
      const relCheck = path.relative(depsHost.workspaceRoot, targetPath);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        throw new Error(`End 节点输出路径不允许越出工作区：${outRel}`);
      }
      const realRoot = fs.realpathSync(depsHost.workspaceRoot);
      const isInsideRealRoot = (candidate: string): boolean => {
        const rel = path.relative(realRoot, candidate);
        return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
      };
      // Walk up to deepest existing ancestor and verify realpath does not escape workspace via symlink
      let probe = path.dirname(targetPath);
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (fs.existsSync(probe) && !isInsideRealRoot(fs.realpathSync(probe))) {
        throw new Error(`End 节点输出路径通过符号链接越出工作区：${outRel}`);
      }
      if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
        throw new Error(`End 节点拒绝写入符号链接目标：${outRel}`);
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      if (!isInsideRealRoot(fs.realpathSync(path.dirname(targetPath)))) {
        throw new Error(`End 节点输出父目录越出工作区：${outRel}`);
      }
      fs.writeFileSync(targetPath, finalOutput, "utf8");
      fileNote = `\n\n[已写入文件: ${outRel}]`;
    }
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "end",
      status: "done",
      outputFilePath: outRel || undefined,
      output: `${finalOutput}${fileNote}`,
      outputs: {
        text: finalOutput,
        output_file: outRel || "",
        isSuccess: true,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });

  registry.register("condition", async (ctx) => {
    const varExpr = (ctx.node.conditionVariable ?? "").trim() || "{{prev_output}}";
    const targetVal =
      renderNodePrompt(varExpr, ctx.goal, ctx.outputsById, ctx.deps, ctx.renderExtra) ||
      (varExpr === "{{prev_output}}" ? ctx.goal : "");
    const pattern = (ctx.node.conditionPattern ?? "").trim();
    const mode = ctx.node.conditionMode ?? "contains";
    ctx.setRenderedInput(
      `判断变量：${varExpr}\n判断规则：${mode}${pattern ? ` ("${pattern}")` : ""}\n\n[变量实际值]\n${targetVal}`,
    );
    let matched = true;
    if (mode === "non_empty") {
      matched = targetVal.trim().length > 0;
    } else if (mode === "is_true") {
      const low = targetVal.trim().toLowerCase();
      matched = low === "true" || low === "1" || low === "yes" || low === "pass";
    } else if (mode === "is_false") {
      const low = targetVal.trim().toLowerCase();
      matched = low === "false" || low === "0" || low === "no" || low === "" || low === "fail";
    } else if (pattern) {
      if (mode === "contains") {
        matched = targetVal.toLowerCase().includes(pattern.toLowerCase());
      } else if (mode === "not_contains") {
        matched = !targetVal.toLowerCase().includes(pattern.toLowerCase());
      } else if (mode === "equals") {
        matched = targetVal.trim().toLowerCase() === pattern.toLowerCase();
      } else if (mode === "not_equals") {
        matched = targetVal.trim().toLowerCase() !== pattern.toLowerCase();
      } else if (mode === "gt") {
        const raw = targetVal.trim();
        const n = Number(raw);
        const p = Number(pattern);
        matched = raw !== "" && Number.isFinite(n) && Number.isFinite(p) && n > p;
      } else if (mode === "lt") {
        const raw = targetVal.trim();
        const n = Number(raw);
        const p = Number(pattern);
        matched = raw !== "" && Number.isFinite(n) && Number.isFinite(p) && n < p;
      } else if (mode === "regex") {
        try {
          matched = new RegExp(pattern, "i").test(targetVal);
        } catch (err) {
          throw new Error(`Condition 节点正则表达式无效 ("${pattern}"): ${(err as Error).message}`);
        }
      }
    }
    const branchResult: "true" | "false" = matched ? "true" : "false";
    return {
      nodeId: ctx.node.id,
      name: ctx.node.name,
      agent: "condition",
      status: "done",
      branchResult,
      output: targetVal,
      outputs: {
        matched,
        branch: branchResult,
        text: targetVal,
        isSuccess: true,
      },
      durationMs: Date.now() - ctx.nodeStart,
    };
  });
}
