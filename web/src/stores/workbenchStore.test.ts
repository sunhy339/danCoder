import { beforeEach, describe, expect, it } from "vitest";
import { useWorkbenchStore } from "./workbenchStore";

describe("useWorkbenchStore", () => {
  beforeEach(() => {
    useWorkbenchStore.getState().resetToFiles();
  });

  it("opens singleton tabs without duplicating and focuses them", () => {
    const store = useWorkbenchStore.getState();
    store.openSingletonTab("review", "审查");
    store.openSingletonTab("review", "审查");

    const next = useWorkbenchStore.getState();
    expect(next.openTabs.map((t) => t.id)).toEqual(["files", "review"]);
    expect(next.activeTab).toBe("review");
  });

  it("upserts file tabs and updates content in place", () => {
    const store = useWorkbenchStore.getState();
    store.upsertTab({
      id: "file:src/a.ts",
      title: "a.ts",
      kind: "file",
      path: "src/a.ts",
      content: "v1",
    });
    store.upsertTab({
      id: "file:src/a.ts",
      title: "a.ts",
      kind: "file",
      path: "src/a.ts",
      content: "v2",
    });

    const next = useWorkbenchStore.getState();
    expect(next.openTabs.filter((t) => t.id === "file:src/a.ts")).toHaveLength(1);
    expect(next.openTabs.find((t) => t.id === "file:src/a.ts")?.content).toBe("v2");
    expect(next.activeTab).toBe("file:src/a.ts");
  });

  it("selects previous neighbor when closing the active tab", () => {
    const store = useWorkbenchStore.getState();
    store.openSingletonTab("review", "审查");
    store.openSingletonTab("browser", "浏览器");
    expect(useWorkbenchStore.getState().activeTab).toBe("browser");

    useWorkbenchStore.getState().closeTab("browser");
    expect(useWorkbenchStore.getState().activeTab).toBe("review");
    expect(useWorkbenchStore.getState().openTabs.map((t) => t.id)).toEqual(["files", "review"]);
  });
});
