export interface DagLayoutNodeInput {
  id: string;
  dependsOn?: string[];
}

export interface DagNodePosition {
  id: string;
  wave: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DagEdgeGeometry {
  id: string;
  fromId: string;
  toId: string;
  path: string;
}

export interface DagLayoutResult {
  positions: Record<string, DagNodePosition>;
  edges: DagEdgeGeometry[];
  canvasWidth: number;
  canvasHeight: number;
  waveCount: number;
}

export interface DagLayoutOptions {
  nodeWidth?: number;
  nodeHeight?: number;
  gapX?: number;
  gapY?: number;
  padX?: number;
  padY?: number;
}

/**
 * Checks whether adding dependency `candidateDepId -> nodeId` would introduce a cycle.
 * Returns true if `candidateDepId` already depends (directly or transitively) on `nodeId`.
 */
export function wouldCreateDagCycle(
  nodes: readonly DagLayoutNodeInput[],
  nodeId: string,
  candidateDepId: string,
): boolean {
  if (nodeId === candidateDepId) return true;
  const depMap = new Map<string, string[]>();
  for (const n of nodes) {
    depMap.set(n.id, n.dependsOn ?? []);
  }
  const visited = new Set<string>();
  const stack = [candidateDepId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === nodeId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const parent of depMap.get(cur) ?? []) {
      if (!visited.has(parent)) stack.push(parent);
    }
  }
  return false;
}

/**
 * Computes a clean left-to-right layered DAG layout (topological waves) with vertically
 * centered parallel rows and smooth horizontal cubic Bezier edge paths.
 */
export function computeDagLayout(
  nodes: readonly DagLayoutNodeInput[],
  opts: DagLayoutOptions = {},
): DagLayoutResult {
  const nodeWidth = opts.nodeWidth ?? 210;
  const nodeHeight = opts.nodeHeight ?? 88;
  const gapX = opts.gapX ?? 76;
  const gapY = opts.gapY ?? 28;
  const padX = opts.padX ?? 32;
  const padY = opts.padY ?? 28;

  if (nodes.length === 0) {
    return {
      positions: {},
      edges: [],
      canvasWidth: 640,
      canvasHeight: 320,
      waveCount: 0,
    };
  }

  const byId = new Map<string, DagLayoutNodeInput>();
  for (const n of nodes) byId.set(n.id, n);

  const waveMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const computeWave = (id: string): number => {
    if (waveMemo.has(id)) return waveMemo.get(id)!;
    if (visiting.has(id)) return 0; // cycle safety
    visiting.add(id);
    const node = byId.get(id);
    const deps = (node?.dependsOn ?? []).filter((d) => byId.has(d) && d !== id);
    const w = deps.length === 0 ? 0 : Math.max(...deps.map((d) => computeWave(d))) + 1;
    visiting.delete(id);
    waveMemo.set(id, w);
    return w;
  };

  const waves = new Map<number, DagLayoutNodeInput[]>();
  let maxWave = 0;
  for (const n of nodes) {
    const w = computeWave(n.id);
    maxWave = Math.max(maxWave, w);
    const list = waves.get(w) ?? [];
    list.push(n);
    waves.set(w, list);
  }

  let maxRows = 1;
  for (const list of waves.values()) {
    maxRows = Math.max(maxRows, list.length);
  }

  const totalContentHeight = maxRows * nodeHeight + Math.max(0, maxRows - 1) * gapY;
  const positions: Record<string, DagNodePosition> = {};

  for (let w = 0; w <= maxWave; w++) {
    const col = waves.get(w) ?? [];
    const colHeight = col.length * nodeHeight + Math.max(0, col.length - 1) * gapY;
    const startY = padY + Math.round((totalContentHeight - colHeight) / 2);
    const x = padX + w * (nodeWidth + gapX);
    for (let r = 0; r < col.length; r++) {
      const y = startY + r * (nodeHeight + gapY);
      positions[col[r].id] = {
        id: col[r].id,
        wave: w,
        row: r,
        x,
        y,
        width: nodeWidth,
        height: nodeHeight,
      };
    }
  }

  const edges: DagEdgeGeometry[] = [];
  for (const n of nodes) {
    const targetPos = positions[n.id];
    if (!targetPos) continue;
    for (const depId of n.dependsOn ?? []) {
      const srcPos = positions[depId];
      if (!srcPos) continue;
      const x1 = srcPos.x + srcPos.width;
      const y1 = srcPos.y + srcPos.height / 2;
      const x2 = targetPos.x;
      const y2 = targetPos.y + targetPos.height / 2;
      const dx = Math.max(36, (x2 - x1) * 0.5);
      const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
      edges.push({
        id: `${depId}->${n.id}`,
        fromId: depId,
        toId: n.id,
        path,
      });
    }
  }

  const waveCount = maxWave + 1;
  const canvasWidth = Math.max(640, padX * 2 + waveCount * nodeWidth + Math.max(0, waveCount - 1) * gapX);
  const canvasHeight = Math.max(320, padY * 2 + totalContentHeight);

  return { positions, edges, canvasWidth, canvasHeight, waveCount };
}
