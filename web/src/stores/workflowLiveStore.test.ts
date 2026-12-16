import { describe, expect, it } from "vitest";
import { useWorkflowLiveStore } from "./workflowLiveStore";

describe("workflowLiveStore.resetLive", () => {
  it("clears liveProgressLogs along with live states and results", () => {
    const store = useWorkflowLiveStore.getState();
    store.applyProgressEvent({ type: "node_start", nodeId: "n1" });
    store.applyProgressEvent({ type: "node_progress", nodeId: "n1", message: "step 1" });
    expect(useWorkflowLiveStore.getState().liveProgressLogs).toEqual({ n1: ["step 1"] });

    useWorkflowLiveStore.getState().resetLive();
    const after = useWorkflowLiveStore.getState();
    expect(after.running).toBe(false);
    expect(after.liveStates).toEqual({});
    expect(after.liveProgress).toEqual({});
    expect(after.liveProgressLogs).toEqual({});
    expect(after.liveResults).toEqual({});
    expect(after.pendingApproval).toBeNull();
  });
});
