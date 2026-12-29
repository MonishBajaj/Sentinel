import { describe, expect, it } from "vitest";
import { Budget } from "../src/cost.ts";
import { readSettings } from "../src/settings.ts";

const usage = (values = {}) => ({
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  ...values,
});
const M = 1_000_000;

describe("Budget", () => {
  it("prices each kind of token", () => {
    const budget = new Budget(100, "claude-opus-5-6");
    budget.record("claude-opus-5-6", usage({ input_tokens: M }));
    expect(budget.totals.costUsd).toBeCloseTo(4);
    budget.record("claude-opus-5-6", usage({ cache_creation_input_tokens: M }));
    expect(budget.totals.costUsd).toBeCloseTo(9);
    budget.record("claude-opus-5-6", usage({ cache_read_input_tokens: M }));
    expect(budget.totals.costUsd).toBeCloseTo(9.2);
    budget.record("claude-opus-5-6", usage({ output_tokens: M }));
    expect(budget.totals.costUsd).toBeCloseTo(29.2);
  });

  it("counts attempts that were declined, and assumes a high price for unknown models", () => {
    const budget = new Budget(100, "claude-opus-5-6");
    budget.record("other", {
      ...usage({ output_tokens: M }),
      iterations: [
        { model: "claude-opus-5-6", ...usage({ output_tokens: M }) },
        { model: "other", ...usage({ output_tokens: M }) },
      ],
    });
    expect(budget.totals.costUsd).toBeCloseTo(70);
  });

  it("never lets a request start that could go over the limit", () => {
    const budget = new Budget(1, "claude-opus-5-6");
    budget.record("claude-opus-5-6", usage({ input_tokens: 100_000, output_tokens: 1_000 }));
    // $0.58 is left. Resending 101,000 tokens can cost $0.505, which leaves $0.075.
    expect(budget.affordableOutput(0)).toBe(3_750);
    expect(budget.affordableOutput(100_000)).toBeLessThan(0);
  });
});

describe("readSettings", () => {
  it("is off unless a budget is set", () => {
    expect(readSettings({})).toBeUndefined();
    expect(readSettings({ SENTINEL_AI_BUDGET: "0" })).toBeUndefined();
    expect(readSettings({ SENTINEL_AI_BUDGET: "0.5" })?.budgetUsd).toBe(0.5);
    expect(readSettings({ SENTINEL_AI_BUDGET: "1", SENTINEL_AI_MODEL: "x" })?.model).toBe("x");
  });

  it("rejects a budget it can't read", () => {
    for (const text of ["$1", "-1", "lots", "Infinity"]) {
      expect(() => readSettings({ SENTINEL_AI_BUDGET: text })).toThrow("US dollars");
    }
  });
});
