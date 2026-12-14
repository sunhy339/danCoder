import fs from "node:fs";
import path from "node:path";
import { sanitizeWorkflowId, validateWorkflowDag } from "./dagValidator.js";
import { BUILTIN_ACP_WORKFLOWS } from "./presets.js";
import type { AcpPipelineRunReport, AcpWorkflowDefinition } from "./types.js";

export class WorkflowStore {
  constructor(private readonly workspaceRoot: string) {}

  private getWorkflowsDir(): string {
    return path.join(this.workspaceRoot, ".dancoder", "workflows");
  }

  private getRunsDir(): string {
    return path.join(this.workspaceRoot, ".dancoder", "acp-runs");
  }

  listWorkflows(): AcpWorkflowDefinition[] {
    const map = new Map<string, AcpWorkflowDefinition>();
    for (const wf of BUILTIN_ACP_WORKFLOWS) {
      map.set(wf.id, wf);
    }
    const dir = this.getWorkflowsDir();
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as AcpWorkflowDefinition;
          if (parsed?.id && Array.isArray(parsed.nodes)) {
            map.set(parsed.id, { ...parsed, builtin: false });
          }
        } catch {
          // ignore corrupt workflow file
        }
      }
    }
    return [...map.values()];
  }

  saveWorkflow(def: AcpWorkflowDefinition): { ok: boolean; workflow?: AcpWorkflowDefinition; error?: string } {
    const id = sanitizeWorkflowId(def.id || def.name);
    if (!id) return { ok: false, error: "Workflow id/name must not be empty." };
    const check = validateWorkflowDag(def.nodes);
    if (!check.ok) return { ok: false, error: check.error };
    const saved: AcpWorkflowDefinition = {
      id,
      name: def.name?.trim() || id,
      description: def.description?.trim(),
      nodes: def.nodes,
      builtin: false,
    };
    const dir = this.getWorkflowsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(saved, null, 2), "utf8");
    return { ok: true, workflow: saved };
  }

  deleteWorkflow(workflowId: string): { ok: boolean; error?: string } {
    const id = sanitizeWorkflowId(workflowId);
    if (!id) return { ok: false, error: "Invalid workflow id." };
    const file = path.join(this.getWorkflowsDir(), `${id}.json`);
    if (!fs.existsSync(file)) {
      return { ok: false, error: `Custom workflow "${id}" not found (built-in templates cannot be deleted).` };
    }
    try {
      fs.unlinkSync(file);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  persistRunReport(report: AcpPipelineRunReport): void {
    const dir = this.getRunsDir();
    const targetPath = path.join(dir, `${report.runId}.json`);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify(report, null, 2), "utf8");
      fs.renameSync(tmpPath, targetPath);
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort();
      if (files.length > 30) {
        for (const old of files.slice(0, files.length - 30)) {
          try {
            fs.unlinkSync(path.join(dir, old));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
  }

  getRunReport(runId: string): AcpPipelineRunReport | null {
    const cleanId = runId.trim().replace(/[^a-zA-Z0-9_-]/g, "");
    if (!cleanId) return null;
    const file = path.join(this.getRunsDir(), `${cleanId}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as AcpPipelineRunReport;
      if (parsed?.runId && Array.isArray(parsed.nodes)) return parsed;
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Builds pinnedOutputs & pinnedStructuredOutputs from a previous (crashed or partial)
   * run report so completed nodes are reused cleanly on resume without re-running them.
   */
  buildResumePinnedMaps(report: AcpPipelineRunReport): {
    pinnedOutputs: Record<string, string>;
    pinnedStructuredOutputs: Record<string, Record<string, unknown>>;
    completedNodeIds: string[];
  } {
    const pinnedOutputs: Record<string, string> = {};
    const pinnedStructuredOutputs: Record<string, Record<string, unknown>> = {};
    const completedNodeIds: string[] = [];
    for (const node of report.nodes) {
      if (node.status === "done") {
        completedNodeIds.push(node.nodeId);
        pinnedOutputs[node.nodeId] = node.output ?? "";
        if (node.outputs && typeof node.outputs === "object") {
          pinnedStructuredOutputs[node.nodeId] = { ...node.outputs };
        }
      }
    }
    return { pinnedOutputs, pinnedStructuredOutputs, completedNodeIds };
  }

  listRunHistory(limit = 25): AcpPipelineRunReport[] {
    const dir = this.getRunsDir();
    if (!fs.existsSync(dir)) return [];
    const reports: AcpPipelineRunReport[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as AcpPipelineRunReport;
        if (parsed?.runId && Array.isArray(parsed.nodes)) {
          reports.push(parsed);
        }
      } catch {
        // ignore corrupt run file
      }
    }
    reports.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return reports.slice(0, Math.max(1, limit));
  }
}

export function formatPipelineReportMarkdown(report: AcpPipelineRunReport): string {
  const statusIcon = report.ok ? "✅ 全部节点完成" : "⚠️ 部分节点异常/跳过";
  const changedSet = new Set<string>();
  for (const n of report.nodes) {
    const files = n.outputs?.changed_files;
    if (Array.isArray(files)) {
      for (const f of files) {
        if (typeof f === "string" && f.trim()) changedSet.add(f.trim());
      }
    }
  }
  const endDone = [...report.nodes].reverse().find((n) => n.agent === "end" && n.status === "done");
  const lastDone = [...report.nodes].reverse().find((n) => n.status === "done");
  const finalBody = report.finalOutput || (endDone ?? lastDone)?.output || "";
  const metaPayload = {
    runId: report.runId,
    workflowName: report.workflowName,
    goal: report.goal,
    ok: report.ok,
    durationMs: report.durationMs,
    changedFiles: Array.from(changedSet).slice(0, 40),
    nodes: report.nodes.map((n) => ({
      nodeId: n.nodeId,
      name: n.name,
      agent: n.agent,
      status: n.status,
      durationMs: n.durationMs,
      error: n.error,
      progressLogs: n.progressLogs?.slice(-12),
      preview: (n.output || "").slice(0, 600),
    })),
  };
  const safeJson = JSON.stringify(metaPayload).replace(/-->/g, "--\\>");
  const lines: string[] = [
    `<!-- DANCODER_WF_REPORT:${safeJson} -->`,
    `### ACP 工作流交付：${report.workflowName}`,
    `- **状态**：${statusIcon} · **总耗时**：${(report.durationMs / 1000).toFixed(1)}s · **节点**：${report.nodes.length} 步`,
    "",
    finalBody || "(无最终文本输出)",
  ];
  if (changedSet.size > 0) {
    lines.push("", `**本次涉及文件 (${changedSet.size})**：${Array.from(changedSet).map((f) => `\`${f}\``).join("、")}`);
  }
  return lines.join("\n").trim();
}
