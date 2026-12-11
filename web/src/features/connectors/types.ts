import type { ConnectorEnvField } from "../../data/connectorsCatalog";

export interface McpModalState {
  name: string;
  displayName?: string;
  target: string;
  desc?: string;
  protocol?: string;
  platforms?: string;
  sourceLabel?: string;
  homepage?: string;
  authNote?: string;
  envFields?: ConnectorEnvField[];
  envValues?: Record<string, string>;
  examplePrompt?: string;
}
