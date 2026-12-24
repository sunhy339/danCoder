import { describe, expect, it } from "vitest";
import {
  computeCircuitBreakerKey,
  computeNormalizedErrorFingerprint,
  computeSingleCallKey,
  CROSS_EPOCH_IDENTICAL_ERROR_THRESHOLD,
  decayTrippedErrorFingerprints,
  evaluateCircuitBreakerTrip,
  REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD,
  type ConsecutiveErrorFingerprint,
} from "../reactLoopHelpers.js";

describe("Edit-epoch-aware CircuitBreaker & error fingerprint helpers", () => {
  it("scopes workspace-sensitive tools by workspaceMutationEpoch while keeping non-workspace tools global", () => {
    const shellCall = { name: "run_shell", arguments: { command: "python -m unittest" } };
    expect(computeCircuitBreakerKey(shellCall, 0)).not.toBe(computeCircuitBreakerKey(shellCall, 1));

    const webCall = { name: "web_fetch", arguments: { url: "https://example.com" } };
    expect(computeCircuitBreakerKey(webCall, 0)).toBe(computeCircuitBreakerKey(webCall, 1));
  });

  it("normalizes volatile timing/timestamps while preserving distinct assertion errors", () => {
    const errA = computeNormalizedErrorFingerprint(
      "ModuleNotFoundError: No module named 'yaml'\nRan 1 test in 0.012s at 2026-12-24T11:40:01Z",
    );
    const errB = computeNormalizedErrorFingerprint(
      "ModuleNotFoundError: No module named 'yaml'\nRan 1 test in 0.049s at 2026-12-24T11:41:22Z",
    );
    const errC = computeNormalizedErrorFingerprint(
      "AssertionError: expected 10 but got 9\nRan 1 test in 0.014s",
    );
    expect(errA).toBe(errB);
    expect(errA).not.toBe(errC);
  });

  it("blocks blind same-epoch retries, allows TDD after mutation epoch bump, and unlocks once after a post-block fix", () => {
    const call = { name: "run_shell", arguments: { command: "python -m unittest" } };
    const baseKey = computeSingleCallKey(call);
    const state = {
      workspaceMutationEpoch: 0,
      consecutiveCallFailures: new Map<string, number>(),
      consecutiveErrorFingerprints: new Map<string, ConsecutiveErrorFingerprint>(),
    };

    // Blind retries in epoch 0 trip at REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD
    state.consecutiveCallFailures.set(computeCircuitBreakerKey(call, 0), REPEAT_FAILURE_CIRCUIT_BREAKER_THRESHOLD);
    const blindTrip = evaluateCircuitBreakerTrip(call, state);
    expect(blindTrip.tripped).toBe(true);
    expect(blindTrip.reason).toBe("same_epoch");

    // Bumping workspaceMutationEpoch (file edited) unblocks TDD verification
    state.workspaceMutationEpoch = 1;
    expect(evaluateCircuitBreakerTrip(call, state).tripped).toBe(false);

    // Repeating identical error across edits trips cross-epoch spin breaker
    state.consecutiveErrorFingerprints.set(baseKey, {
      fingerprint: "same_fp",
      count: CROSS_EPOCH_IDENTICAL_ERROR_THRESHOLD,
      blockedOnce: false,
    });
    expect(evaluateCircuitBreakerTrip(call, state)).toMatchObject({
      tripped: true,
      reason: "identical_error_across_edits",
    });

    // Dummy edit BEFORE being blocked once does not sneak past the breaker
    decayTrippedErrorFingerprints(state.consecutiveErrorFingerprints);
    expect(evaluateCircuitBreakerTrip(call, state).tripped).toBe(true);

    // Once blocked once, a subsequent edit or dependency install unlocks 1 fresh verification shot
    state.consecutiveErrorFingerprints.set(baseKey, {
      fingerprint: "same_fp",
      count: CROSS_EPOCH_IDENTICAL_ERROR_THRESHOLD,
      blockedOnce: true,
    });
    decayTrippedErrorFingerprints(state.consecutiveErrorFingerprints);
    expect(evaluateCircuitBreakerTrip(call, state).tripped).toBe(false);
    expect(state.consecutiveErrorFingerprints.get(baseKey)?.count).toBe(CROSS_EPOCH_IDENTICAL_ERROR_THRESHOLD - 1);
  });
});
