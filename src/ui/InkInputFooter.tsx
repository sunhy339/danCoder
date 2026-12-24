import React from "react";
import { Box, Text } from "ink";
import type { AgentController } from "../input/agentController.js";
import {
  formatCompactTokens,
  type InkAutocompleteState,
  type InkStatusState,
} from "./inkAppTypes.js";

export interface InkInputFooterProps {
  controller: AgentController;
  safeWidth: number;
  divider: string;
  input: string;
  cursorPos: number;
  status: InkStatusState;
  autocomplete: InkAutocompleteState;
  suggestionIdx: number;
  verboseMode: boolean;
}

export const InkInputFooter: React.FC<InkInputFooterProps> = ({
  controller,
  safeWidth,
  divider,
  input,
  cursorPos,
  status,
  autocomplete,
  suggestionIdx,
  verboseMode,
}) => (
  <>
    <Box flexDirection="column" width={safeWidth}>
      <Text
        wrap="truncate"
        color={
          autocomplete.mode === "shell"
            ? "yellow"
            : status.state === "idle"
              ? "gray"
              : "cyan"
        }
      >
        {divider}
      </Text>
      <Box paddingX={1} width={safeWidth} flexDirection="column">
        {(() => {
          const before = input.slice(0, cursorPos);
          const at = input[cursorPos] ?? " ";
          const after = input.slice(cursorPos + 1);
          const fullLines = `${before}\u0000${at}\u0001${after}`.split("\n");
          return fullLines.map((ln, idx) => {
            const markerIdx = ln.indexOf("\u0000");
            const prefix =
              idx === 0
                ? autocomplete.mode === "shell"
                  ? "! "
                  : status.state === "idle"
                    ? "> "
                    : "* "
                : "  ";
            if (markerIdx === -1) {
              return (
                <Text key={idx}>
                  <Text bold color={autocomplete.mode === "shell" ? "yellow" : status.state === "idle" ? "green" : "cyan"}>
                    {prefix}
                  </Text>
                  <Text>{ln}</Text>
                </Text>
              );
            }
            const endIdx = ln.indexOf("\u0001", markerIdx + 1);
            const pre = ln.slice(0, markerIdx);
            const curChar = ln.slice(markerIdx + 1, endIdx);
            const post = ln.slice(endIdx + 1);
            return (
              <Text key={idx}>
                <Text bold color={autocomplete.mode === "shell" ? "yellow" : status.state === "idle" ? "green" : "cyan"}>
                  {prefix}
                </Text>
                <Text>{pre}</Text>
                <Text inverse>{curChar}</Text>
                <Text>{post}</Text>
              </Text>
            );
          });
        })()}
      </Box>
      <Text
        wrap="truncate"
        color={
          autocomplete.mode === "shell"
            ? "yellow"
            : status.state === "idle"
              ? "gray"
              : "cyan"
        }
      >
        {divider}
      </Text>
    </Box>

    {autocomplete.mode === "shell" && (
      <Box paddingX={1} width={safeWidth}>
        <Text color="yellow" dimColor>
          [Shell Passthrough] Runs directly in {controller.config.sandboxMode} sandbox without calling LLM.
        </Text>
      </Box>
    )}
    {autocomplete.items.length > 0 && (() => {
      const MAX_VISIBLE = 8;
      const total = autocomplete.items.length;
      const safeIdx = Math.min(suggestionIdx, Math.max(0, total - 1));
      const half = Math.floor(MAX_VISIBLE / 2);
      const start = Math.max(0, Math.min(safeIdx - half, Math.max(0, total - MAX_VISIBLE)));
      const visible = autocomplete.items.slice(start, start + MAX_VISIBLE);
      return (
        <Box flexDirection="column" paddingX={1} width={safeWidth}>
          {visible.map((item, vIdx) => {
            const actualIdx = start + vIdx;
            const active = actualIdx === safeIdx;
            return (
              <Box key={item.value} justifyContent="space-between">
                <Text color={active ? "cyan" : undefined} bold={active} wrap="truncate">
                  {active ? "> " : "  "}
                  {item.label}
                </Text>
                <Text dimColor wrap="truncate">{item.description}</Text>
              </Box>
            );
          })}
          <Text dimColor wrap="truncate">
            {"  "}(Up/Down select · Tab complete · Enter run · {safeIdx + 1}/{total})
          </Text>
        </Box>
      );
    })()}

    <Box justifyContent="space-between" gap={2} paddingX={1} width={safeWidth}>
      <Text dimColor wrap="truncate">
        [{status.state}
        {status.step > 0 ? ` s${status.step}` : ""}] {controller.config.model} (
        {controller.config.reasoningEffort}) |{" "}
        <Text
          color={
            controller.permissionGate.getMode() === "plan"
              ? "magenta"
              : controller.permissionGate.getMode() === "auto-edit"
                ? "green"
                : undefined
          }
        >
          {controller.permissionGate.getMode()}
        </Text>
        {controller.isAgentTeamEnabled() && (
          <Text color="cyan" bold>
            {" "}
            | TEAM
          </Text>
        )}{" "}
        | {controller.config.sandboxMode} | {verboseMode ? "verbose" : "compact"} (Ctrl+O)
      </Text>
      <Text dimColor wrap="truncate">
        tok: {formatCompactTokens(status.usage.totalTokens)} | cache:{" "}
        {formatCompactTokens(status.usage.cachedTokens ?? 0)}
        {status.usage.promptTokens > 0
          ? ` (${Math.round(((status.usage.cachedTokens ?? 0) / status.usage.promptTokens) * 100)}%)`
          : ""}
        {status.queueLength > 0 ? ` | q:${status.queueLength}` : ""}
      </Text>
    </Box>
  </>
);
