import path from "node:path";

export const DEFAULT_MAX_TOOL_CONCURRENCY = 10;

/** Bounded local pool preserving input order. */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: cap }, () => runWorker()));
  return results;
}

export function getMaxToolConcurrency(): number {
  const raw = Number.parseInt(process.env.DANCODER_MAX_TOOL_CONCURRENCY || "", 10);
  return Number.isFinite(raw) && raw >= 1 && raw <= 64 ? raw : DEFAULT_MAX_TOOL_CONCURRENCY;
}

export function normalizeCanonicalEditPath(rawPath: string, workspaceRoot?: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const resolved = path.resolve(workspaceRoot || process.cwd(), trimmed);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

// Bound slow work independently without reserving idle slots. Shell is opaque:
// treat every command as potentially build-sized rather than parsing commands.
const limits = { read: 6, build: 2, network: 2, other: Infinity };
type Group = keyof typeof limits;
function groupFor(name: string): Group {
  switch (name) {
    case "read_file": case "glob": case "grep": case "codebase_search": return "read";
    case "run_shell": case "verify_changes": case "build": return "build";
    case "web_fetch": case "web_search": case "generate_image": return "network";
    default: return name.startsWith("mcp_") ? "network" : "other";
  }
}

// These orchestrators can wait for nested pipeline executions. Count the leaf
// work, not its waiting parent (otherwise a global cap of one deadlocks).
const parents = new Set(["run_code_tools", "delegate_subagent", "send_subagent_message", "check_subagent"]);
const active = { read: 0, build: 0, network: 0, other: 0 };
let running = 0;
type Release = () => void;
interface Waiter {
  group: Group;
  grant: (release: Release) => void;
}
const pending: Waiter[] = [];

// First eligible in FIFO order. A saturated category cannot occupy a global
// permit while waiting, or prevent another category from starting.
function drain(): void {
  const cap = getMaxToolConcurrency();
  while (running < cap) {
    const index = pending.findIndex(({ group }) => active[group] < limits[group]);
    if (index < 0) return;
    const [{ group, grant }] = pending.splice(index, 1);
    running++;
    active[group]++;
    grant(() => {
      running--;
      active[group]--;
      drain();
    });
  }
}

function acquire(group: Group, signal?: AbortSignal): Promise<Release> {
  return new Promise((resolve, reject) => {
    const waiter: Waiter = { group, grant(release) {
      signal?.removeEventListener("abort", cancel);
      resolve(release);
    } };
    function cancel() {
      const idx = pending.indexOf(waiter);
      if (idx >= 0) pending.splice(idx, 1);
      reject(new Error("Cancelled: tool execution aborted while queued."));
    }
    pending.push(waiter);
    signal?.addEventListener("abort", cancel, { once: true });
    drain();
  });
}

export async function runScheduled<T>(name: string, signal: AbortSignal | undefined, execute: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  if (parents.has(name)) return execute();
  const release = await acquire(groupFor(name), signal);
  try {
    signal?.throwIfAborted();
    return await execute();
  } finally {
    release();
  }
}

// Reserve writes before asynchronous hooks/approval. A rewritten target joins
// its new queue before authorization. Never hold a global slot for a prompt.
const writes = new Map<string, Set<WriteReservation>>();
export class WriteReservation {
  private key = "";
  private wake?: () => void;

  constructor(private readonly root: string, private readonly signal?: AbortSignal) {
    signal?.addEventListener("abort", this.cancel, { once: true });
  }

  setPath(raw: string): void {
    const key = normalizeCanonicalEditPath(raw || ".", this.root) || this.root;
    if (this.key === key || this.signal?.aborted) return;
    this.leave();
    this.key = key;
    if (!writes.has(key)) writes.set(key, new Set());
    writes.get(key)!.add(this);
  }

  private leave(): void {
    const queue = writes.get(this.key);
    if (!queue?.delete(this)) return;
    const next = queue.values().next().value;
    if (next) next.wake?.();
    else writes.delete(this.key);
  }

  private cancel = () => {
    this.leave();
    this.wake?.();
  };

  async wait(): Promise<void> {
    if (!this.signal?.aborted && writes.get(this.key)?.values().next().value !== this) {
      await new Promise<void>(resolve => { this.wake = resolve; });
    }
    // Once admitted, keep exclusion until execution settles even on abort.
    this.signal?.removeEventListener("abort", this.cancel);
  }

  release(): void {
    this.signal?.removeEventListener("abort", this.cancel);
    this.leave();
  }
}
