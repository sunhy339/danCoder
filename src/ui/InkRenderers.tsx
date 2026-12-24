import React from "react";
import { Box, Static, Text } from "ink";
import type { HistoryItem } from "./inkAppTypes.js";

export const DiffAwareBody: React.FC<{ body: string; maxLines?: number }> = ({ body, maxLines = 24 }) => {
  const allLines = body.split(/\r?\n/);
  const clipped = allLines.length > maxLines;
  const lines = clipped ? allLines.slice(0, maxLines) : allLines;
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => {
        if (line.startsWith("diff --git ") || line.startsWith("index ")) {
          return (
            <Text key={i} bold color="cyan">
              {line}
            </Text>
          );
        }
        if (line.startsWith("@@ ")) {
          return (
            <Text key={i} color="cyan">
              {line}
            </Text>
          );
        }
        if (line.startsWith("+++") || line.startsWith("+")) {
          return (
            <Text key={i} color="green">
              {line}
            </Text>
          );
        }
        if (line.startsWith("---") || line.startsWith("-")) {
          return (
            <Text key={i} color="red">
              {line}
            </Text>
          );
        }
        return (
          <Text key={i} dimColor>
            {line}
          </Text>
        );
      })}
      {clipped && (
        <Text dimColor>... ({allLines.length - maxLines} more lines omitted)</Text>
      )}
    </Box>
  );
};

const InlineRichText: React.FC<{ line: string }> = ({ line }) => {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return (
    <Text>
      {parts.map((part, idx) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <Text key={idx} bold>
              {part.slice(2, -2)}
            </Text>
          );
        }
        return <Text key={idx}>{part}</Text>;
      })}
    </Text>
  );
};

export const MarkdownLite: React.FC<{ text: string }> = ({ text }) => {
  const lines = text.split(/\r?\n/);
  let inCode = false;
  return (
    <Box flexDirection="column">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("```")) {
          inCode = !inCode;
          return (
            <Text key={i} dimColor>
              {line}
            </Text>
          );
        }
        if (inCode) {
          return (
            <Text key={i} color="gray">
              {"  "}
              {line}
            </Text>
          );
        }
        if (/^#{1,4}\s+/.test(line)) {
          return (
            <Text key={i} bold color="cyan">
              {line.replace(/^#{1,4}\s+/, "")}
            </Text>
          );
        }
        if (trimmed.startsWith("> ")) {
          return (
            <Text key={i} color="cyan" dimColor>
              {"  | "}
              {trimmed.slice(2)}
            </Text>
          );
        }
        if (/^\|[\s-:|]+\|$/.test(trimmed)) {
          return (
            <Text key={i} dimColor>
              {"  " + "-".repeat(Math.min(60, trimmed.length))}
            </Text>
          );
        }
        if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
          const cells = trimmed
            .slice(1, -1)
            .split("|")
            .map((c) => c.trim());
          return (
            <Text key={i}>
              {"  "}
              {cells.join("  |  ")}
            </Text>
          );
        }
        return <InlineRichText key={i} line={line} />;
      })}
    </Box>
  );
};

export const InkHistoryStaticList: React.FC<{
  history: HistoryItem[];
  safeWidth: number;
  bannerRule: string;
}> = ({ history, safeWidth, bannerRule }) => (
  <Static items={history}>
    {(item) => (
      <Box key={item.id} flexDirection="column" marginBottom={1} width={safeWidth}>
        {item.kind === "banner" && (
          <Box flexDirection="column" width={safeWidth}>
            <Text color="cyan">{bannerRule}</Text>
            <Text bold color="cyan">
              {" "}
              {item.title}
            </Text>
            <Text>{item.body}</Text>
            <Text color="cyan">{bannerRule}</Text>
          </Box>
        )}
        {item.kind === "user" && (
          <Text>
            <Text bold color="green">
              {">"}{" "}
            </Text>
            <Text>{item.body}</Text>
          </Text>
        )}
        {item.kind === "assistant" && (
          <Box flexDirection="column">
            <MarkdownLite text={item.body} />
          </Box>
        )}
        {item.kind === "tool" && (
          <Box flexDirection="column" paddingLeft={2}>
            <Text>
              <Text bold color={item.isError ? "red" : "green"}>
                {item.title}
              </Text>
              {item.diffStats ? (
                <Text>
                  {"  "}
                  <Text color="green">+{item.diffStats.added}</Text>{" "}
                  <Text color="red">-{item.diffStats.removed}</Text>
                </Text>
              ) : null}
              {item.meta ? <Text dimColor>{"  "}{item.meta}</Text> : null}
            </Text>
            {!item.compact && <DiffAwareBody body={item.body} />}
          </Box>
        )}
        {item.kind === "notice" && (
          item.compact ? (
            <Text dimColor>{item.body}</Text>
          ) : item.body.includes("diff --git ") || item.body.includes("\n@@ ") ? (
            <DiffAwareBody body={item.body} maxLines={48} />
          ) : (
            <Text color={item.isError ? "red" : "blue"}>{item.body}</Text>
          )
        )}
        {item.kind === "error" && (
          <Text bold color="red">
            Error: {item.body}
          </Text>
        )}
      </Box>
    )}
  </Static>
);
