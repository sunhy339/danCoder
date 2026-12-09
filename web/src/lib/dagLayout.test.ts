import { describe, expect, it } from "vitest";
import { computeDagLayout, wouldCreateDagCycle } from "./dagLayout";

describe("dagLayout", () => {
  it("computes layered topological waves and Bezier edges for a diamond DAG", () => {
    const layout = computeDagLayout([
      { id: "design", dependsOn: [] },
      { id: "backend", dependsOn: ["design"] },
      { id: "frontend", dependsOn: ["design"] },
      { id: "review", dependsOn: ["backend", "frontend"] },
    ]);

    expect(layout.waveCount).toBe(3);
    expect(layout.positions.design.wave).toBe(0);
    expect(layout.positions.backend.wave).toBe(1);
    expect(layout.positions.frontend.wave).toBe(1);
    expect(layout.positions.review.wave).toBe(2);

    // Parallel wave nodes share x and have distinct y
    expect(layout.positions.backend.x).toBe(layout.positions.frontend.x);
    expect(layout.positions.backend.y).not.toBe(layout.positions.frontend.y);
    // Single-node waves are vertically centered between the two parallel rows
    expect(layout.positions.design.y).toBe(layout.positions.review.y);

    expect(layout.edges).toHaveLength(4);
    expect(layout.edges.every((e) => e.path.startsWith("M ") && e.path.includes(" C "))).toBe(true);
  });

  it("detects direct and transitive cycles before adding a dependency", () => {
    const nodes = [
      { id: "a", dependsOn: [] },
      { id: "b", dependsOn: ["a"] },
      { id: "c", dependsOn: ["b"] },
    ];
    expect(wouldCreateDagCycle(nodes, "a", "a")).toBe(true);
    expect(wouldCreateDagCycle(nodes, "a", "b")).toBe(true);
    expect(wouldCreateDagCycle(nodes, "a", "c")).toBe(true);
    expect(wouldCreateDagCycle(nodes, "c", "a")).toBe(false);
  });
});
