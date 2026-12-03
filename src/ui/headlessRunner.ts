import type { AgentEvent } from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";
import { extractJsonFromText, validateAgainstJsonSchema } from "./watchRunner.js";

/**
 * Node: final_output + headless_schema_watch (Headless / JSON Event Stream & Schema Runner)
 * Allows running dancoder non-interactively for scripts, CI, and end-to-end tests.
 */
export async function runHeadless(
  controller: AgentController,
  prompt: string,
  options: { json?: boolean; outputSchema?: Record<string, unknown> } = {},
): Promise<{ finalText: string; parsedJson?: unknown; exitCode: number }> {
  let finalText = "";
  let hadError = false;
  const suppressRawStdout = Boolean(options.outputSchema);

  const unsubscribe = controller.eventBus.subscribe((ev: AgentEvent) => {
    if (options.json) {
      if (ev.type === "ask_approval") {
        process.stdout.write(JSON.stringify({ type: "ask_approval", request: ev.request }) + "\n");
        ev.resolve({
          callId: ev.request.callId,
          decision: "deny",
          reason: "Headless mode without --mode bypass/auto-edit cannot interactively approve.",
        });
        return;
      }
      if (ev.type === "ask_continue") {
        ev.resolve({ continueRunning: false });
        return;
      }
      if (ev.type === "ask_plan_approval") {
        ev.resolve({ decision: "keep_planning", feedback: "Headless mode cannot interactively approve plans." });
        return;
      }
      if (ev.type === "ask_user_question") {
        ev.resolve({ selected: [], cancelled: true });
        return;
      }
      if (ev.type === "turn_end") {
        finalText = ev.finalText;
      }
      if (!suppressRawStdout) {
        process.stdout.write(JSON.stringify(ev) + "\n");
      }
    } else {
      switch (ev.type) {
        case "text_delta":
          if (!suppressRawStdout) process.stdout.write(ev.delta);
          break;
        case "tool_start":
          process.stderr.write(`\n[tool] ${ev.toolName}(${JSON.stringify(ev.args).slice(0, 120)})\n`);
          break;
        case "tool_end":
          process.stderr.write(
            `[tool ${ev.isError ? "ERR" : "OK"} ${ev.durationMs}ms] ${ev.toolName}: ${ev.summary}\n`,
          );
          break;
        case "ask_approval":
          process.stderr.write(
            `[approval denied in headless] ${ev.request.summary} (pass --mode auto-edit or --mode bypass)\n`,
          );
          ev.resolve({
            callId: ev.request.callId,
            decision: "deny",
            reason: "Headless mode cannot interactively prompt for approval.",
          });
          break;
        case "ask_continue":
          ev.resolve({ continueRunning: false });
          break;
        case "ask_plan_approval":
          ev.resolve({ decision: "keep_planning", feedback: "Headless mode cannot interactively approve plans." });
          break;
        case "ask_user_question":
          ev.resolve({ selected: [], cancelled: true });
          break;
        case "system_notice":
          process.stderr.write(`[${ev.level}] ${ev.message}\n`);
          break;
        case "error":
          hadError = true;
          process.stderr.write(`[error] ${ev.message}\n`);
          break;
        case "turn_end":
          finalText = ev.finalText;
          if (!suppressRawStdout && !finalText.endsWith("\n")) process.stdout.write("\n");
          break;
      }
    }
  });

  try {
    await controller.start();
    const effectivePrompt = options.outputSchema
      ? [
          prompt,
          "",
          "IMPORTANT: Your final response MUST be a single valid JSON value conforming strictly to this JSON Schema (no extra prose):",
          "```json",
          JSON.stringify(options.outputSchema, null, 2),
          "```",
        ].join("\n")
      : prompt;

    await controller.submitInput(effectivePrompt);

    if (options.outputSchema) {
      const attemptValidate = (raw: string) => {
        const extracted = extractJsonFromText(raw);
        if (!extracted.ok) return { valid: false as const, errors: [extracted.error] };
        const errs = validateAgainstJsonSchema(extracted.value, options.outputSchema!);
        if (errs.length > 0) return { valid: false as const, errors: errs };
        return { valid: true as const, value: extracted.value };
      };

      let check = attemptValidate(finalText);
      if (!check.valid) {
        process.stderr.write(
          `[schema] Initial output failed validation (${check.errors.join("; ")}). Requesting 1-shot repair...\n`,
        );
        await controller.submitInput(
          `Your previous output failed JSON Schema validation:\n${check.errors.join("\n")}\n\nRespond ONLY with valid JSON conforming to the schema.`,
        );
        check = attemptValidate(finalText);
      }

      if (!check.valid) {
        process.stderr.write(`[schema error] Validation failed: ${check.errors.join("; ")}\n`);
        return { finalText, exitCode: 2 };
      }

      process.stdout.write(JSON.stringify(check.value, null, 2) + "\n");
      return { finalText, parsedJson: check.value, exitCode: hadError ? 1 : 0 };
    }
  } finally {
    unsubscribe();
  }

  return { finalText, exitCode: hadError ? 1 : 0 };
}
