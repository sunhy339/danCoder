import { describe, expect, it } from "vitest";
import {
  buildNodeTestOutputs,
  buildPermissionPrefix,
  maskSensitiveText,
  previewNodePromptInput,
  renderNodePrompt,
} from "../templateResolver.js";
import type { AcpWorkflowNode } from "../types.js";

describe("P1-7: Shared single-node test preview & production variable resolution", () => {
  it("generates the exact same node input for test preview and production render under identical snapshot", () => {
    const node: AcpWorkflowNode = {
      id: "deploy",
      name: "部署检查",
      kind: "agent",
      agent: "dancoder",
      dependsOn: ["start", "review"],
      permissionMode: "readonly",
      promptTemplate:
        "工作区：{{node.start.workspace}}\n审查结论：{{node.review.text}}\n环境：{{input.env}}\n目标：{{goal}}",
    };

    const { outputs, structuredOutputs } = buildNodeTestOutputs({
      dependsOn: node.dependsOn,
      mockUpstreamByNode: { review: "LGTM，所有单测通过" },
      mockStructuredByNode: {
        start: { workspace: "D:/repo/app", branch: "master" },
        review: { text: "LGTM，所有单测通过", isSuccess: true },
      },
    });

    const preview = previewNodePromptInput({
      node,
      goal: "发布 v0.2.0",
      outputsById: outputs,
      structuredOutputsById: structuredOutputs,
      inputs: { env: "staging" },
    });

    const productionPrompt =
      buildPermissionPrefix(node.permissionMode) +
      renderNodePrompt(node.promptTemplate, "发布 v0.2.0", outputs, node.dependsOn ?? [], {
        inputs: { env: "staging" },
        structuredOutputsById: structuredOutputs,
        maxVarChars: 16_000,
      });

    expect(preview.renderedPrompt).toBe(productionPrompt);
    expect(preview.missingVariables).toEqual([]);
    expect(preview.resolvedVariables.map((v) => v.token)).toEqual(
      expect.arrayContaining(["{{node.start.workspace}}", "{{node.review.text}}", "{{input.env}}", "{{goal}}"]),
    );
  });

  it("explicitly reports missing variables instead of pretending they matched", () => {
    const node: AcpWorkflowNode = {
      id: "merge",
      name: "汇总",
      kind: "agent",
      agent: "dancoder",
      dependsOn: ["start", "review"],
      promptTemplate:
        "WS={{node.start.workspace}} | Review={{node.review.text}} | MissingField={{node.start.nonexistent}} | MissingInput={{input.token}}",
    };

    const { outputs, structuredOutputs } = buildNodeTestOutputs({
      dependsOn: node.dependsOn,
      mockStructuredByNode: { start: { workspace: "/proj" } },
    });

    const preview = previewNodePromptInput({
      node,
      goal: "检查",
      outputsById: outputs,
      structuredOutputsById: structuredOutputs,
      inputs: {},
    });

    expect(preview.missingVariables).toEqual(
      expect.arrayContaining(["{{node.review.text}}", "{{node.start.nonexistent}}", "{{input.token}}"]),
    );
    expect(preview.missingVariables).not.toContain("{{node.start.workspace}}");
  });

  it("masks credentials in preview output and resolved variable previews", () => {
    const raw =
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc | openai=sk-proj1234567890abcdef | gh=ghp_1234567890abcdef1234 | api_key=my_super_secret_99";
    const masked = maskSensitiveText(raw);
    expect(masked).not.toContain("eyJhbGci");
    expect(masked).not.toContain("sk-proj1234567890abcdef");
    expect(masked).not.toContain("ghp_1234567890abcdef1234");
    expect(masked).not.toContain("my_super_secret_99");
    expect(masked).toContain("***REDACTED***");

    const node: AcpWorkflowNode = {
      id: "call",
      name: "API 调用",
      kind: "agent",
      agent: "dancoder",
      promptTemplate: "使用密钥 {{input.secret}} 访问服务",
    };
    const preview = previewNodePromptInput({
      node,
      goal: "测试",
      outputsById: new Map(),
      structuredOutputsById: new Map(),
      inputs: { secret: "sk-live-abcdef1234567890" },
    });

    expect(preview.maskedPrompt).toContain("***REDACTED***");
    expect(preview.maskedPrompt).not.toContain("sk-live-abcdef1234567890");
    expect(preview.resolvedVariables[0]?.masked).toBe(true);
    expect(preview.resolvedVariables[0]?.valuePreview).toBe("***REDACTED***");
  });
});
