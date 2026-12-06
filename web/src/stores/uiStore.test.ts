import { beforeEach, describe, expect, it } from "vitest";
import { useUIStore } from "./uiStore";

describe("useUIStore", () => {
  beforeEach(() => {
    useUIStore.setState({
      activeView: "chat",
      openCenterTabs: [],
      activeSettingsTab: "model",
      showLeft: true,
      showRight: true,
      showTerminal: false,
      showPalette: false,
    });
  });

  it("opens non-chat views into openCenterTabs without duplicates and closes back to chat", () => {
    useUIStore.getState().openView("schedules");
    useUIStore.getState().openView("schedules");
    expect(useUIStore.getState().activeView).toBe("schedules");
    expect(useUIStore.getState().openCenterTabs).toEqual(["schedules"]);

    useUIStore.getState().closeCenterTab("schedules");
    expect(useUIStore.getState().openCenterTabs).toEqual([]);
    expect(useUIStore.getState().activeView).toBe("chat");
  });

  it("jumps directly to a specific settings section via openSettingsSection", () => {
    useUIStore.getState().openSettingsSection("permissions");
    const st = useUIStore.getState();
    expect(st.activeView).toBe("settings");
    expect(st.activeSettingsTab).toBe("permissions");
    expect(st.openCenterTabs).toContain("settings");
  });

  it("supports boolean values and functional updaters for panel toggles", () => {
    useUIStore.getState().setShowLeft(false);
    expect(useUIStore.getState().showLeft).toBe(false);
    useUIStore.getState().setShowLeft((prev) => !prev);
    expect(useUIStore.getState().showLeft).toBe(true);

    useUIStore.getState().setShowTerminal((prev) => !prev);
    expect(useUIStore.getState().showTerminal).toBe(true);
  });
});
