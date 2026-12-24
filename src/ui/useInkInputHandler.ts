import type React from "react";
import { useInput } from "ink";
import type { AgentController } from "../input/agentController.js";
import { saveClipboardImage } from "../input/clipboardImage.js";
import {
  moveCursorVertical,
  type ActivePicker,
  type CustomProviderWizard,
  type HistoryItem,
  type InkAutocompleteState,
  type PendingApproval,
  type PendingContinue,
  type PendingPlanApproval,
  type PendingQuestion,
  type PickerCommand,
} from "./inkAppTypes.js";

export interface UseInkInputHandlerParams {
  controller: AgentController;
  exit: () => void;
  pushHistory: (item: Omit<HistoryItem, "id">) => void;
  openPickerFor: (cmd: PickerCommand) => Promise<void>;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  cursorPos: number;
  setCursorPos: React.Dispatch<React.SetStateAction<number>>;
  inputHistory: string[];
  setInputHistory: React.Dispatch<React.SetStateAction<string[]>>;
  historyCursor: number;
  setHistoryCursor: React.Dispatch<React.SetStateAction<number>>;
  autocomplete: InkAutocompleteState;
  suggestionIdx: number;
  setSuggestionIdx: React.Dispatch<React.SetStateAction<number>>;
  pendingApproval: PendingApproval | null;
  setPendingApproval: React.Dispatch<React.SetStateAction<PendingApproval | null>>;
  pendingQuestion: PendingQuestion | null;
  setPendingQuestion: React.Dispatch<React.SetStateAction<PendingQuestion | null>>;
  pendingContinue: PendingContinue | null;
  setPendingContinue: React.Dispatch<React.SetStateAction<PendingContinue | null>>;
  pendingPlanApproval: PendingPlanApproval | null;
  setPendingPlanApproval: React.Dispatch<React.SetStateAction<PendingPlanApproval | null>>;
  providerWizard: CustomProviderWizard | null;
  setProviderWizard: React.Dispatch<React.SetStateAction<CustomProviderWizard | null>>;
  activePicker: ActivePicker | null;
  setActivePicker: React.Dispatch<React.SetStateAction<ActivePicker | null>>;
  setQueuedSteers: React.Dispatch<React.SetStateAction<string[]>>;
  setConfigTick: React.Dispatch<React.SetStateAction<number>>;
  setVerboseMode: React.Dispatch<React.SetStateAction<boolean>>;
  verboseModeRef: React.MutableRefObject<boolean>;
  pastedBlocksRef: React.MutableRefObject<Map<string, string>>;
  pasteCounterRef: React.MutableRefObject<number>;
}

export function useInkInputHandler(p: UseInkInputHandlerParams): void {
  const {
    controller,
    exit,
    pushHistory,
    openPickerFor,
    input,
    setInput,
    cursorPos,
    setCursorPos,
    inputHistory,
    setInputHistory,
    historyCursor,
    setHistoryCursor,
    autocomplete,
    suggestionIdx,
    setSuggestionIdx,
    pendingApproval,
    setPendingApproval,
    pendingQuestion,
    setPendingQuestion,
    pendingContinue,
    setPendingContinue,
    pendingPlanApproval,
    setPendingPlanApproval,
    providerWizard,
    setProviderWizard,
    activePicker,
    setActivePicker,
    setQueuedSteers,
    setConfigTick,
    setVerboseMode,
    verboseModeRef,
    pastedBlocksRef,
    pasteCounterRef,
  } = p;

  useInput((ch, key) => {
    // 1. Inline Permission Approval intercept
    if (pendingApproval) {
      if (pendingApproval.denyReasonMode) {
        if (key.escape) {
          setPendingApproval((prev) => (prev ? { ...prev, denyReasonMode: false, denyReasonBuffer: "" } : null));
          return;
        }
        if (key.return) {
          const cur = pendingApproval;
          const reason = cur.denyReasonBuffer?.trim() || "User declined in TUI.";
          setPendingApproval(null);
          cur.resolve({ callId: cur.request.callId, decision: "deny", reason });
          return;
        }
        if (key.backspace || key.delete) {
          setPendingApproval((prev) =>
            prev ? { ...prev, denyReasonBuffer: (prev.denyReasonBuffer ?? "").slice(0, -1) } : null,
          );
          return;
        }
        if (!key.ctrl && !key.meta && ch) {
          setPendingApproval((prev) =>
            prev ? { ...prev, denyReasonBuffer: (prev.denyReasonBuffer ?? "") + ch } : null,
          );
        }
        return;
      }

      const lower = ch.toLowerCase();
      if (lower === "y" || key.return) {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 允许一次] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow" });
      } else if (lower === "a") {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 本会话] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow_session" });
      } else if (lower === "p") {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [放行: 永久规则] ${cur.request.summary}`, compact: true });
        cur.resolve({ callId: cur.request.callId, decision: "allow_always" });
      } else if (lower === "r") {
        setPendingApproval((prev) => (prev ? { ...prev, denyReasonMode: true, denyReasonBuffer: "" } : null));
      } else if (lower === "n" || key.escape) {
        const cur = pendingApproval;
        setPendingApproval(null);
        pushHistory({ kind: "notice", body: `  [已拒绝] ${cur.request.summary}`, compact: true });
        cur.resolve({
          callId: cur.request.callId,
          decision: "deny",
          reason: "User declined in TUI.",
        });
      }
      return;
    }

    // 1.5 Interactive User Question Card
    if (pendingQuestion) {
      const totalOpts = pendingQuestion.request.options.length + 1;
      const otherIdx = pendingQuestion.request.options.length;

      if (pendingQuestion.customMode) {
        if (key.escape) {
          setPendingQuestion((prev) => (prev ? { ...prev, customMode: false, customBuffer: "" } : null));
          return;
        }
        if (key.return) {
          const cur = pendingQuestion;
          const customText = cur.customBuffer.trim();
          setPendingQuestion(null);
          const selectedLabels = cur.selected.map((i) => cur.request.options[i]?.label).filter(Boolean);
          cur.resolve({ selected: selectedLabels, customText: customText || undefined });
          return;
        }
        if (key.backspace || key.delete) {
          setPendingQuestion((prev) => (prev ? { ...prev, customBuffer: prev.customBuffer.slice(0, -1) } : null));
          return;
        }
        if (!key.ctrl && !key.meta && ch) {
          setPendingQuestion((prev) => (prev ? { ...prev, customBuffer: prev.customBuffer + ch } : null));
        }
        return;
      }

      if (key.escape) {
        const cur = pendingQuestion;
        setPendingQuestion(null);
        cur.resolve({ selected: [], cancelled: true });
        return;
      }
      if (key.upArrow) {
        setPendingQuestion((prev) =>
          prev ? { ...prev, cursorIdx: (prev.cursorIdx - 1 + totalOpts) % totalOpts } : null,
        );
        return;
      }
      if (key.downArrow) {
        setPendingQuestion((prev) =>
          prev ? { ...prev, cursorIdx: (prev.cursorIdx + 1) % totalOpts } : null,
        );
        return;
      }
      if (ch === " " && pendingQuestion.request.multiSelect && pendingQuestion.cursorIdx < otherIdx) {
        setPendingQuestion((prev) => {
          if (!prev) return null;
          const exists = prev.selected.includes(prev.cursorIdx);
          const nextSel = exists
            ? prev.selected.filter((i) => i !== prev.cursorIdx)
            : [...prev.selected, prev.cursorIdx];
          return { ...prev, selected: nextSel };
        });
        return;
      }
      if (key.return) {
        if (pendingQuestion.cursorIdx === otherIdx) {
          setPendingQuestion((prev) => (prev ? { ...prev, customMode: true, customBuffer: "" } : null));
          return;
        }
        const cur = pendingQuestion;
        setPendingQuestion(null);
        if (cur.request.multiSelect) {
          const indices = cur.selected.length > 0 ? cur.selected : [cur.cursorIdx];
          const labels = indices.map((i) => cur.request.options[i]?.label).filter(Boolean);
          cur.resolve({ selected: labels });
        } else {
          const chosen = cur.request.options[cur.cursorIdx]?.label;
          cur.resolve({ selected: chosen ? [chosen] : [] });
        }
        return;
      }
      return;
    }

    // 2. Inline Continue intercept
    if (pendingContinue) {
      const lower = ch.toLowerCase();
      if (lower === "y" || key.return) {
        const cur = pendingContinue;
        setPendingContinue(null);
        cur.resolve({ continueRunning: true, extraSteps: 10 });
      } else if (lower === "n" || key.escape) {
        const cur = pendingContinue;
        setPendingContinue(null);
        cur.resolve({ continueRunning: false });
      }
      return;
    }

    // 2.2 Inline Plan Approval intercept
    if (pendingPlanApproval) {
      const lower = ch.toLowerCase();
      if (lower === "1" || lower === "y" || key.return) {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "approve_auto_edit" });
        setConfigTick((t) => t + 1);
      } else if (lower === "2") {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "approve_default" });
        setConfigTick((t) => t + 1);
      } else if (lower === "3" || lower === "n" || key.escape) {
        const cur = pendingPlanApproval;
        setPendingPlanApproval(null);
        cur.resolve({ decision: "keep_planning" });
      }
      return;
    }

    // 2.4 Custom Provider Inline Wizard
    if (providerWizard) {
      if (key.escape) {
        setProviderWizard(null);
        return;
      }
      if (key.backspace || key.delete) {
        setProviderWizard((prev) => (prev ? { ...prev, buffer: prev.buffer.slice(0, -1) } : null));
        return;
      }
      if (key.return) {
        const val = providerWizard.buffer.trim();
        if (providerWizard.step === "name") {
          const name = val || "custom";
          setProviderWizard({ ...providerWizard, name, step: "baseUrl", buffer: "" });
        } else if (providerWizard.step === "baseUrl") {
          if (!val) return;
          setProviderWizard({ ...providerWizard, baseUrl: val, step: "apiKey", buffer: "" });
        } else if (providerWizard.step === "apiKey") {
          setProviderWizard({ ...providerWizard, apiKey: val, step: "model", buffer: "" });
        } else if (providerWizard.step === "model") {
          const finalName = providerWizard.name;
          const finalUrl = providerWizard.baseUrl;
          const finalKey = providerWizard.apiKey || controller.config.apiKey;
          const finalModel = val || controller.config.model;
          setProviderWizard(null);
          const setCmd = `/provider set ${finalUrl} ${finalKey} ${finalModel}`;
          const saveCmd = `/provider save ${finalName}`;
          void controller
            .submitInput(setCmd)
            .then(() => controller.submitInput(saveCmd))
            .then(() => setConfigTick((t) => t + 1));
        }
        return;
      }
      if (!key.ctrl && !key.meta && ch) {
        setProviderWizard((prev) => (prev ? { ...prev, buffer: prev.buffer + ch } : null));
      }
      return;
    }

    // 2.5 Interactive Inline Picker
    if (activePicker) {
      const filtered = activePicker.items.filter(
        (item) =>
          !activePicker.filter ||
          item.value.toLowerCase().includes(activePicker.filter.toLowerCase()),
      );
      const total = filtered.length;

      if (key.escape) {
        setActivePicker(null);
        return;
      }
      if (key.upArrow && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: (prev.selectedIdx - 1 + total) % total } : null,
        );
        return;
      }
      if (key.downArrow && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: (prev.selectedIdx + 1) % total } : null,
        );
        return;
      }
      if (key.pageUp && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: Math.max(0, prev.selectedIdx - 10) } : null,
        );
        return;
      }
      if (key.pageDown && total > 0) {
        setActivePicker((prev) =>
          prev ? { ...prev, selectedIdx: Math.min(total - 1, prev.selectedIdx + 10) } : null,
        );
        return;
      }
      if (key.return) {
        const chosen = filtered[activePicker.selectedIdx] ?? filtered[0];
        const cmd = activePicker.commandPrefix;
        setActivePicker(null);
        if (chosen) {
          if (chosen.value === "__custom__") {
            setProviderWizard({
              step: "name",
              name: "",
              baseUrl: "",
              apiKey: "",
              model: "",
              buffer: "",
            });
            return;
          }
          const fullCmd = `${cmd} ${chosen.value}`;
          pushHistory({ kind: "user", body: fullCmd });
          void controller.submitInput(fullCmd).then(() => {
            if (cmd === "/resume") {
              const replayed = controller.getRecentSessionMessages(8);
              for (const m of replayed) {
                pushHistory({ kind: m.role === "user" ? "user" : "assistant", body: m.content });
              }
            }
            setConfigTick((t) => t + 1);
          });
        }
        return;
      }
      if (key.backspace || key.delete) {
        setActivePicker((prev) =>
          prev ? { ...prev, filter: prev.filter.slice(0, -1), selectedIdx: 0 } : null,
        );
        return;
      }
      if (!key.ctrl && !key.meta && ch) {
        setActivePicker((prev) =>
          prev ? { ...prev, filter: prev.filter + ch, selectedIdx: 0 } : null,
        );
      }
      return;
    }

    // 3. Global shortcuts
    if (key.ctrl && ch === "c") {
      if (controller.isRunning()) controller.interrupt();
      else exit();
      return;
    }

    if (key.escape && controller.isRunning()) {
      controller.interrupt();
      return;
    }

    if (key.tab && key.shift) {
      const next = controller.cyclePermissionMode();
      setConfigTick((t) => t + 1);
      pushHistory({ kind: "notice", body: `Mode switched to "${next}" (Shift+Tab to cycle).` });
      return;
    }

    if (key.ctrl && ch === "o") {
      const next = !verboseModeRef.current;
      verboseModeRef.current = next;
      setVerboseMode(next);
      pushHistory({
        kind: "notice",
        body: `  [输出模式] ${next ? "详细展开 (显示全部工具输出与 Diff)" : "极简单行 (按 Ctrl+O 展开详情)"}`,
        compact: true,
      });
      return;
    }

    // 4. Autocomplete navigation
    if (autocomplete.items.length > 0) {
      if (key.tab) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen) {
          const prefix = input.slice(0, autocomplete.replaceStart);
          const next = prefix + chosen.value + " ";
          setInput(next);
          setCursorPos(next.length);
        }
        return;
      }
      if (key.upArrow) {
        setSuggestionIdx((prev) => (prev - 1 + autocomplete.items.length) % autocomplete.items.length);
        return;
      }
      if (key.downArrow) {
        setSuggestionIdx((prev) => (prev + 1) % autocomplete.items.length);
        return;
      }
    }

    // 5. Input line editing
    if (key.ctrl && ch === "v") {
      const relImg = saveClipboardImage(controller.config.workspaceRoot);
      if (relImg) {
        const token = `@${relImg} `;
        setInput((prev) => prev.slice(0, cursorPos) + token + prev.slice(cursorPos));
        setCursorPos((pos) => pos + token.length);
        pushHistory({ kind: "notice", body: `Attached clipboard image: ${relImg}` });
      } else {
        pushHistory({
          kind: "notice",
          body: "No image found in clipboard (copy a screenshot first, or attach via @path/to/image.png).",
        });
      }
      return;
    }

    if (key.ctrl && ch === "j") {
      setInput((prev) => prev.slice(0, cursorPos) + "\n" + prev.slice(cursorPos));
      setCursorPos((pos) => pos + 1);
      return;
    }

    if (key.return) {
      if (input.endsWith("\\") && cursorPos === input.length) {
        setInput((prev) => prev.slice(0, -1) + "\n");
        return;
      }
      let submitted = input.trim();
      if (autocomplete.mode === "slash" && autocomplete.items.length > 0) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen && chosen.value !== submitted) submitted = chosen.value;
      } else if (autocomplete.mode === "slash_arg" && autocomplete.items.length > 0) {
        const chosen = autocomplete.items[suggestionIdx] ?? autocomplete.items[0];
        if (chosen) submitted = input.slice(0, autocomplete.replaceStart) + chosen.value;
      }
      setInput("");
      setCursorPos(0);
      setHistoryCursor(-1);
      if (!submitted) return;

      const displaySubmitted = submitted;
      if (pastedBlocksRef.current.size > 0) {
        for (const [token, raw] of pastedBlocksRef.current.entries()) {
          if (submitted.includes(token)) submitted = submitted.split(token).join(raw);
        }
        pastedBlocksRef.current.clear();
      }

      if (
        submitted === "/model" ||
        submitted === "/provider" ||
        submitted === "/mode" ||
        submitted === "/sandbox" ||
        submitted === "/effort" ||
        submitted === "/rewind" ||
        submitted === "/resume"
      ) {
        void openPickerFor(submitted);
        return;
      }

      setInputHistory((prev) => [displaySubmitted, ...prev.slice(0, 49)]);
      if (controller.isRunning() && !submitted.startsWith("/") && !submitted.startsWith("!")) {
        setQueuedSteers((prev) => [...prev, displaySubmitted]);
      } else {
        pushHistory({ kind: "user", body: displaySubmitted });
      }
      void controller.submitInput(submitted).then(() => setConfigTick((t) => t + 1));
      return;
    }

    if (key.leftArrow) { setCursorPos((pos) => Math.max(0, pos - 1)); return; }
    if (key.rightArrow) { setCursorPos((pos) => Math.min(input.length, pos + 1)); return; }
    if (key.ctrl && ch === "a") { setCursorPos(0); return; }
    if (key.ctrl && ch === "e") { setCursorPos(input.length); return; }

    if (key.backspace || key.delete) {
      if (cursorPos > 0) {
        setInput((prev) => prev.slice(0, cursorPos - 1) + prev.slice(cursorPos));
        setCursorPos((pos) => Math.max(0, pos - 1));
      }
      return;
    }

    if (key.upArrow) {
      const movedUp = moveCursorVertical(input, cursorPos, -1);
      if (movedUp !== null) { setCursorPos(movedUp); return; }
      if (inputHistory.length === 0) return;
      const nextIdx = Math.min(historyCursor + 1, inputHistory.length - 1);
      setHistoryCursor(nextIdx);
      setInput(inputHistory[nextIdx]);
      setCursorPos(inputHistory[nextIdx].length);
      return;
    }

    if (key.downArrow) {
      const movedDown = moveCursorVertical(input, cursorPos, 1);
      if (movedDown !== null) { setCursorPos(movedDown); return; }
      if (historyCursor <= 0) {
        setHistoryCursor(-1);
        setInput("");
        setCursorPos(0);
      } else {
        const nextIdx = historyCursor - 1;
        setHistoryCursor(nextIdx);
        setInput(inputHistory[nextIdx]);
        setCursorPos(inputHistory[nextIdx].length);
      }
      return;
    }

    if (!key.ctrl && !key.meta && ch) {
      const normalizedPaste = ch.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const pasteLines = normalizedPaste.split("\n").length;
      if (pasteLines >= 4 || normalizedPaste.length >= 250) {
        const tagId = ++pasteCounterRef.current;
        const token = `[Pasted #${tagId} · ${pasteLines}L/${normalizedPaste.length}c]`;
        pastedBlocksRef.current.set(token, normalizedPaste);
        setInput((prev) => prev.slice(0, cursorPos) + token + prev.slice(cursorPos));
        setCursorPos((pos) => pos + token.length);
      } else {
        setInput((prev) => prev.slice(0, cursorPos) + normalizedPaste + prev.slice(cursorPos));
        setCursorPos((pos) => pos + normalizedPaste.length);
      }
    }
  });
}
