import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootDir = process.cwd();
const distDir = path.join(rootDir, "dist");

const [
  { loadConfig },
  { AgentController },
  { probeAllLocalRuntimes },
  { inspectWorktreeDiff, removeWorkflowWorktree },
] = await Promise.all([
  import(pathToFileURL(path.join(distDir, "input", "configLoader.js")).href),
  import(pathToFileURL(path.join(distDir, "input", "agentController.js")).href),
  import(pathToFileURL(path.join(distDir, "extensions", "localRuntimeAuth.js")).href),
  import(pathToFileURL(path.join(distDir, "workflow", "worktreeIsolation.js")).href),
]);

function initTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dancoder-live-e2e-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "e2e@dancoder.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "DanCoder Live E2E"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "hello.ts"), "export const greeting = 'hello';\n", "utf8");
  execFileSync("git", ["add", "hello.ts"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

const runtimes = await probeAllLocalRuntimes();
const config = loadConfig(rootDir);
const liveEngines = [];

if (config.apiKey && config.model) {
  liveEngines.push({ id: "dancoder", label: `DanCoder (${config.provider}/${config.model})`, ready: true });
}
for (const rt of runtimes) {
  if (rt.installed && rt.loggedIn) {
    liveEngines.push({ id: rt.id, label: `${rt.name} (${rt.version || "installed"})`, ready: true });
  }
}

const repoDir = initTempGitRepo();
const results = [];
const createdWorktrees = [];

try {
  const repoConfig = { ...loadConfig(repoDir), workspaceRoot: repoDir };
  const controller = new AgentController(repoConfig);

  // Test up to 2 ready engines in parallel isolated worktrees with a tight 35s timeout
  const targets = liveEngines.slice(0, 2);
  if (targets.length === 0) {
    results.push({
      engine: "none",
      status: "skipped",
      reason: "No live API key or logged-in local CLI runtime detected on this host.",
    });
  } else {
    const nodes = [
      { id: "start", name: "开始", kind: "start", agent: "dancoder", dependsOn: [], promptTemplate: "" },
      ...targets.map((eng, idx) => ({
        id: `live_${idx + 1}`,
        name: `实机节点 ${eng.id}`,
        kind: "agent",
        agent: eng.id,
        isolateWorktree: true,
        permissionMode: "chat",
        timeoutMs: 35_000,
        dependsOn: ["start"],
        promptTemplate: `Reply with a single short line: LIVE_OK_${eng.id.toUpperCase()}`,
      })),
    ];

    const startedAt = Date.now();
    const report = await controller.acpHarness.runPipeline({
      goal: "Real multi-runtime live E2E verification",
      nodes,
    });
    const totalMs = Date.now() - startedAt;

    for (const nodeRes of report.nodes) {
      if (nodeRes.nodeId === "start") continue;
      if (nodeRes.worktreePath) createdWorktrees.push(nodeRes.worktreePath);
      const diffSnap = nodeRes.worktreePath ? inspectWorktreeDiff(nodeRes.worktreePath) : null;
      results.push({
        engine: nodeRes.agent,
        status: nodeRes.status,
        durationMs: nodeRes.durationMs,
        worktreeIsolated: Boolean(nodeRes.worktreePath && nodeRes.worktreePath !== repoDir),
        branch: diffSnap?.branch || nodeRes.worktreeBranch || "",
        outputPreview: (nodeRes.output || nodeRes.error || "").slice(0, 160).replace(/\s+/g, " "),
      });
    }

    const mainUntouched = fs.readFileSync(path.join(repoDir, "hello.ts"), "utf8") === "export const greeting = 'hello';\n";
    console.log(
      JSON.stringify(
        {
          detectedRuntimes: runtimes.map((r) => ({ id: r.id, installed: r.installed, loggedIn: r.loggedIn, version: r.version })),
          testedEngines: targets.map((t) => t.label),
          pipelineOk: report.ok,
          totalMs,
          mainUntouched,
          results,
        },
        null,
        2,
      ),
    );
  }
  controller.dispose();
} finally {
  for (const wt of createdWorktrees) removeWorkflowWorktree(repoDir, wt);
  fs.rmSync(repoDir, { recursive: true, force: true });
}
