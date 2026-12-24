import React from "react";
import { Box, Text } from "ink";
import type { PlanState } from "../contracts/types.js";
import type {
  ActivePicker,
  CustomProviderWizard,
  PendingApproval,
  PendingContinue,
  PendingPlanApproval,
  PendingQuestion,
} from "./inkAppTypes.js";

export interface InkOverlaysProps {
  safeWidth: number;
  divider: string;
  pendingApproval: PendingApproval | null;
  pendingQuestion: PendingQuestion | null;
  pendingContinue: PendingContinue | null;
  pendingPlanApproval: PendingPlanApproval | null;
  providerWizard: CustomProviderWizard | null;
  activePicker: ActivePicker | null;
  activePlan: PlanState | null;
  queuedSteers: string[];
}

export const InkOverlays: React.FC<InkOverlaysProps> = ({
  safeWidth,
  divider,
  pendingApproval,
  pendingQuestion,
  pendingContinue,
  pendingPlanApproval,
  providerWizard,
  activePicker,
  activePlan,
  queuedSteers,
}) => (
  <>
    {pendingApproval && (
      <Box flexDirection="column" marginBottom={1} width={safeWidth}>
        <Text color="yellow">{divider}</Text>
        <Text bold color="yellow">
          [Permission Required · {pendingApproval.request.riskLevel}]
        </Text>
        <Text>{pendingApproval.request.summary}</Text>
        {pendingApproval.denyReasonMode ? (
          <Text>
            <Text bold color="red">Deny reason (Enter to send, Esc back): </Text>
            <Text>{pendingApproval.denyReasonBuffer ?? ""}</Text>
            <Text inverse> </Text>
          </Text>
        ) : (
          <Text dimColor>
            [Y/Enter] Allow once · [A] Session "{pendingApproval.request.scopeRule}" · [P] Always save · [R] Deny+reason · [N/Esc] Deny
          </Text>
        )}
        <Text color="yellow">{divider}</Text>
      </Box>
    )}

    {pendingQuestion && (
      <Box flexDirection="column" marginBottom={1} width={safeWidth}>
        <Text color="cyan">{divider}</Text>
        <Text bold color="cyan">
          [Question{pendingQuestion.request.multiSelect ? " · multi-select" : ""}] {pendingQuestion.request.question}
        </Text>
        {pendingQuestion.request.options.map((opt, idx) => {
          const active = idx === pendingQuestion.cursorIdx && !pendingQuestion.customMode;
          const checked = pendingQuestion.selected.includes(idx);
          const marker = pendingQuestion.request.multiSelect
            ? checked ? "[x] " : "[ ] "
            : active ? "> " : "  ";
          return (
            <Text key={idx} color={active ? "cyan" : undefined} bold={active}>
              {"  "}
              {marker}
              {idx + 1}. {opt.label}
              {opt.description ? ` — ${opt.description}` : ""}
            </Text>
          );
        })}
        {(() => {
          const otherIdx = pendingQuestion.request.options.length;
          const active = pendingQuestion.cursorIdx === otherIdx || pendingQuestion.customMode;
          return (
            <Text color={active ? "cyan" : undefined} bold={active}>
              {"  "}
              {active ? "> " : "  "}
              {otherIdx + 1}. Other (type custom answer)
              {pendingQuestion.customMode ? `: ${pendingQuestion.customBuffer}` : ""}
              {pendingQuestion.customMode && <Text inverse> </Text>}
            </Text>
          );
        })()}
        <Text dimColor>
          {pendingQuestion.customMode
            ? "  (Enter submit custom answer · Esc back)"
            : pendingQuestion.request.multiSelect
              ? "  (Up/Down move · Space toggle · Enter submit · Esc cancel)"
              : "  (Up/Down move · Enter select · Esc cancel)"}
        </Text>
        <Text color="cyan">{divider}</Text>
      </Box>
    )}

    {pendingContinue && (
      <Box flexDirection="column" marginBottom={1} width={safeWidth}>
        <Text color="magenta">{divider}</Text>
        <Text bold color="magenta">
          [Loop Guard · Step {pendingContinue.step}]
        </Text>
        <Text>{pendingContinue.reason}</Text>
        <Text dimColor>[Y / Enter] Continue (+10 steps)   [N / Esc] Stop</Text>
        <Text color="magenta">{divider}</Text>
      </Box>
    )}

    {pendingPlanApproval && (
      <Box flexDirection="column" marginBottom={1} width={safeWidth}>
        <Text color="magenta">{divider}</Text>
        <Text bold color="magenta">
          [Plan Ready for Approval] {pendingPlanApproval.plan.goal}
        </Text>
        <Text dimColor>Saved to: {pendingPlanApproval.plan.planFilePath}</Text>
        <Text color="green">  [1 / Enter] Approve &amp; execute (auto-edit)</Text>
        <Text color="yellow">  [2]         Approve &amp; execute (default — ask before edits)</Text>
        <Text dimColor>  [3 / Esc]   Keep planning (revise plan)</Text>
        <Text color="magenta">{divider}</Text>
      </Box>
    )}

    {providerWizard && (
      <Box flexDirection="column" marginBottom={1} width={safeWidth}>
        <Text color="cyan">{divider}</Text>
        <Text bold color="cyan">
          [Add Custom LLM Provider] (Enter next · Esc cancel)
        </Text>
        {providerWizard.name && <Text dimColor>  Name    : {providerWizard.name}</Text>}
        {providerWizard.baseUrl && <Text dimColor>  BaseURL : {providerWizard.baseUrl}</Text>}
        {providerWizard.step === "model" && (
          <Text dimColor>
            {"  "}API Key : {providerWizard.apiKey ? "******" : "(keep current)"}
          </Text>
        )}
        <Text>
          <Text bold color="green">
            {providerWizard.step === "name"
              ? "  Profile Name (e.g. my-relay): "
              : providerWizard.step === "baseUrl"
                ? "  Base URL (e.g. https://api.xxx.com/v1): "
                : providerWizard.step === "apiKey"
                  ? "  API Key (leave empty to keep current): "
                  : "  Default Model (leave empty to keep current): "}
          </Text>
          <Text>
            {providerWizard.step === "apiKey"
              ? "*".repeat(providerWizard.buffer.length)
              : providerWizard.buffer}
          </Text>
          <Text inverse> </Text>
        </Text>
        <Text color="cyan">{divider}</Text>
      </Box>
    )}

    {activePicker && (() => {
      const filtered = activePicker.items.filter(
        (item) =>
          !activePicker.filter ||
          item.value.toLowerCase().includes(activePicker.filter.toLowerCase()),
      );
      const windowSize = 10;
      const clampedIdx = Math.min(activePicker.selectedIdx, Math.max(0, filtered.length - 1));
      const scrollStart = Math.max(
        0,
        Math.min(clampedIdx - Math.floor(windowSize / 2), Math.max(0, filtered.length - windowSize)),
      );
      const visible = filtered.slice(scrollStart, scrollStart + windowSize);
      const rangeInfo =
        filtered.length > windowSize
          ? ` [${scrollStart + 1}-${scrollStart + visible.length} / ${filtered.length}]`
          : "";
      return (
        <Box flexDirection="column" marginBottom={1} width={safeWidth}>
          <Text color="cyan">{divider}</Text>
          <Text bold color="cyan">
            {activePicker.title}
            {rangeInfo}
            {activePicker.filter ? ` [filter: ${activePicker.filter}]` : ""}
          </Text>
          {visible.length === 0 ? (
            <Text dimColor>  (no matching options)</Text>
          ) : (
            visible.map((item, idx) => {
              const realIdx = scrollStart + idx;
              const selected = realIdx === clampedIdx;
              const isCur = item.value === activePicker.currentValue;
              return (
                <Box key={item.value} justifyContent="space-between">
                  <Text color={selected ? "cyan" : undefined} bold={selected}>
                    {selected ? "> " : "  "}
                    {item.label}
                    {isCur ? " *" : ""}
                  </Text>
                  <Text dimColor>{item.description}</Text>
                </Box>
              );
            })
          )}
          <Text dimColor>  (Up/Down/PgUp/PgDn scroll · Type to filter · Enter select · Esc cancel)</Text>
          <Text color="cyan">{divider}</Text>
        </Box>
      );
    })()}

    {activePlan && activePlan.steps.length > 0 && (() => {
      const doneCount = activePlan.steps.filter((s) => s.status === "done").length;
      return (
        <Box flexDirection="column" marginBottom={1} paddingX={1} width={safeWidth}>
          <Text bold color="cyan">
            [Plan: {activePlan.goal.slice(0, Math.max(20, safeWidth - 20))} ({doneCount}/{activePlan.steps.length})]
          </Text>
          {activePlan.steps.map((s, idx) => {
            const mark =
              s.status === "done"
                ? "[x]"
                : s.status === "in_progress"
                  ? "[>]"
                  : s.status === "failed"
                    ? "[!]"
                    : "[ ]";
            const color =
              s.status === "done"
                ? "green"
                : s.status === "in_progress"
                  ? "yellow"
                  : s.status === "failed"
                    ? "red"
                    : undefined;
            return (
              <Text key={s.id} color={color} dimColor={s.status === "done"}>
                {"  "}
                {mark} {idx + 1}. {s.title}
              </Text>
            );
          })}
        </Box>
      );
    })()}

    {queuedSteers.length > 0 && (
      <Box flexDirection="column" paddingX={1} marginBottom={0} width={safeWidth}>
        {queuedSteers.map((q, idx) => (
          <Text key={idx} dimColor wrap="truncate">
            {"  "}[排队引导] {q} (等待下一步注入)
          </Text>
        ))}
      </Box>
    )}
  </>
);
