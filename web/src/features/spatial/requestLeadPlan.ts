import type { PlannedLeadTask } from "./spatialSceneOps";

export interface LeadPlan {
  goal: string;
  tasks: PlannedLeadTask[];
  fallbackMessage: string | null;
}

export async function requestLeadPlan(goal: string, availableAgents: string[]): Promise<LeadPlan> {
  const res = await fetch("/api/spatial/decompose", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal, availableAgents }),
  });
  const json = await res.json();
  if (!res.ok || !json.ok || !Array.isArray(json.tasks) || !json.tasks.length) {
    throw new Error(json.error || "未能生成有效的拆解规划，请重试。");
  }
  const stamp = Date.now().toString(36);
  return {
    goal,
    fallbackMessage: !json.fallback ? null : json.fallbackReason === "invalid_response"
      ? "模型返回的规划格式无效。" : "模型暂时不可用。",
    tasks: json.tasks.map((task: Omit<PlannedLeadTask, "id">, idx: number) => ({
      ...task, id: `plan_${stamp}_${idx}`,
    })),
  };
}
