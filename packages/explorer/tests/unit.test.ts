import { describe, expect, it } from "vitest";
import { findMismatch } from "../src/page-text.ts";
import { parseCall, tools } from "../src/tools.ts";

describe("findMismatch", () => {
  const page = '# Your cart\n[3] input "Quantity" is "1"\nTotal\n$8.00\n[4] button "Buy"';
  const check = (evidence: string[], absent: string[] = []) =>
    findMismatch(page, { evidence, absent });

  it("ignores line breaks and reference numbers", () => {
    expect(check(["Total $8.00", '[9] button "Buy"'])).toBeUndefined();
  });

  it("needs evidence in order, and once for each time it's listed", () => {
    expect(check(["$8.00", "Total"])).toContain("after");
    expect(check(["$8.00", "$8.00"])).toContain("after");
    expect(check(["$9.00"])).toContain("isn't on the page");
  });

  it("rejects text that should be absent", () => {
    expect(check(["Total"], ["Quantity"])).toContain("is on the page");
    expect(check(["Total"], ["Mug"])).toBeUndefined();
  });
});

describe("tools", () => {
  it("checks input before anything runs", () => {
    expect(parseCall("click", { ref: 1, double: false })).toEqual({
      name: "click",
      input: { ref: 1, double: false },
    });
    expect(parseCall("click", { ref: "1" })).toContain("Invalid input");
    expect(parseCall("toString", {})).toContain("no tool");
  });

  it("only uses schema features that strict tools support", () => {
    const text = JSON.stringify(tools);
    expect(text).not.toMatch(/"(minimum|maximum|\$schema)"/);
    for (const tool of tools) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.additionalProperties).toBe(false);
    }
  });
});
