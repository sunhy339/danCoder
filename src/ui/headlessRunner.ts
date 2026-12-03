import type { AgentEvent } from "../contracts/types.js";
import type { AgentController } from "../input/agentController.js";

/**
 * Node: final_output (Headless / JSON Event Stream Runner)
 * Allows running dancoder non-interactively for scripts, CI, and end-to-end tests.
 */
export async function runHeadless(
  controller: AgentController,
  prompt: string,
  options: { json?: boolean } = {},
): Promise<{ finalText: string; exitCode: number }> {
  let finalText = "";
  let hadError = false;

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
      process.stdout.write(JSON.stringify(ev) + "\n");
    } else {
      switch (ev.type) {
        case "text_delta":
          process.stdout.write(ev.delta);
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
          if (!finalText.endsWith("\n")) process.stdout.write("\n");
          break;
      }
    }
  });

  try {
    await controller.start();
    await controller.submitInput(prompt);
  } finally {
    unsubscribe();
  }

  return { finalText, exitCode: hadError ? 1 : 0 };
}
