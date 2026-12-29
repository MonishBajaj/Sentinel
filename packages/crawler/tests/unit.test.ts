import { describe, expect, it } from "vitest";
import type { Control, PageModel } from "../src/page-model.ts";
import { isLocalUrl } from "../src/local-url.ts";
import { describeStep, planActions } from "../src/plan.ts";
import { dropEchoes, normalize } from "../src/signals.ts";

function control(kind: Control["kind"], label: string, options: string[] = []): Control {
  return { kind, label, options, selector: `body > ${label}` };
}

describe("planActions", () => {
  it("tries awkward values, every option and every button", () => {
    const model: PageModel = {
      links: [],
      forms: [],
      controls: [control("text", "Search"), control("select", "Sort", ["a", "b"])],
    };
    const steps = planActions(model).flatMap((action) => action.steps);
    expect(steps.filter((step) => step.type === "fill")).toHaveLength(3);
    expect(steps.filter((step) => step.type === "select").map((step) => step.value)).toEqual([
      "a",
      "b",
    ]);
  });

  it("submits forms empty, with valid data and with special characters", () => {
    const model: PageModel = {
      links: [],
      controls: [],
      forms: [
        {
          selector: "form",
          label: "Send",
          fields: [control("text", "Name"), control("email", "Email")],
          submit: control("button", "Send"),
        },
      ],
    };
    const actions = planActions(model);
    expect(actions.map((action) => action.steps.length)).toEqual([1, 3, 3]);
    expect(actions[1].steps[1]).toMatchObject({ value: "test@example.com" });
    expect(new Set(actions.map((action) => action.key)).size).toBe(3);
  });
});

describe("signals", () => {
  it("normalizes details that change between runs", () => {
    const id = "271b8ff8-5c51-463d-8c88-09ea59f79046";
    expect(normalize(`GET http://127.0.0.1:4000/orders/${id}`, "http://127.0.0.1:4000")).toBe(
      "GET /orders/:id",
    );
  });

  it("drops console copies of an exception but keeps other errors", () => {
    const thrown = { kind: "uncaught-exception", target: "boom", message: "boom" } as const;
    const echo = { kind: "console-error", target: "Error: boom", message: "Error: boom" } as const;
    const other = { kind: "console-error", target: "x", message: "something else" } as const;
    expect(dropEchoes([echo, thrown, other])).toEqual([thrown, other]);
  });
});

it("describes steps in plain words", () => {
  const field = { type: "fill", selector: "input", label: "Search" } as const;
  expect(describeStep({ ...field, value: "(" })).toBe('Type ( into "Search"');
  expect(describeStep({ ...field, value: "" })).toBe('Clear "Search"');
  expect(describeStep({ ...field, value: "x".repeat(99) })).toContain("99 characters");
});

it("only accepts sites on this computer", () => {
  expect(isLocalUrl("http://localhost:3000/shop")).toBe(true);
  expect(isLocalUrl("http://127.0.0.1:3000")).toBe(true);
  const others = ["https://example.com", "http://localhost.example.com", "file:///etc", "", "x"];
  expect(others.filter(isLocalUrl)).toEqual([]);
});
