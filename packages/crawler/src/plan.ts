import type { Control, Form, PageModel } from "./page-model.ts";
import type { Step } from "./types.ts";

export interface Action {
  /** The same action on two pages has the same key, so shared UI isn't tested everywhere. */
  key: string;
  steps: Step[];
}

/** Punctuation that breaks naive regular expressions, HTML, SQL and URLs. */
const SPECIAL = `'"<>&%#?+*()[]{}\\`;
const LONG = "x".repeat(2_000);
const MAX_OPTIONS = 10;

function fill(control: Control, value: string): Step {
  return { type: "fill", selector: control.selector, label: control.label, value };
}

function click(control: Control): Step {
  return { type: "click", selector: control.selector, label: control.label };
}

function controlVariants(control: Control): Step[] {
  switch (control.kind) {
    case "button":
    case "toggle":
      return [click(control)];
    case "select":
      return control.options.slice(0, MAX_OPTIONS).map((value) => ({
        type: "select",
        selector: control.selector,
        label: control.label,
        value,
      }));
    case "number":
      return ["", "0", "-1", "1.5", "999999"].map((value) => fill(control, value));
    default:
      return ["test", SPECIAL, LONG].map((value) => fill(control, value));
  }
}

function fieldStep(field: Control, text: string): Step[] {
  switch (field.kind) {
    case "email":
      return [fill(field, "test@example.com")];
    case "number":
      return [fill(field, "1")];
    case "select":
      return controlVariants(field).slice(0, 1);
    case "toggle":
      return [click(field)];
    default:
      return [fill(field, text)];
  }
}

function formVariants(form: Form): Step[][] {
  const submit = click(form.submit);
  const variants = [
    [submit],
    [...form.fields.flatMap((field) => fieldStep(field, "test")), submit],
  ];
  if (form.fields.some((field) => field.kind === "text")) {
    variants.push([...form.fields.flatMap((field) => fieldStep(field, SPECIAL)), submit]);
  }
  return variants;
}

/** Decides what to try on a page. The same page always gives the same plan. */
export function planActions(model: PageModel): Action[] {
  const actions: Action[] = [];
  for (const control of model.controls) {
    for (const step of controlVariants(control)) {
      const value = "value" in step ? step.value : "";
      actions.push({ key: `${control.kind}|${control.label}|${value}`, steps: [step] });
    }
  }
  for (const form of model.forms) {
    const fields = form.fields.map((field) => field.label).join(",");
    formVariants(form).forEach((steps, index) => {
      actions.push({ key: `form|${form.label}|${fields}|${index}`, steps });
    });
  }
  return actions;
}

export function describeStep(step: Step): string {
  switch (step.type) {
    case "visit":
      return `Open ${step.path}`;
    case "click":
      return `Click "${step.label}"`;
    case "double-click":
      return `Double-click "${step.label}"`;
    case "select":
      return `Choose "${step.value}" in "${step.label}"`;
    case "fill": {
      if (step.value === "") return `Clear "${step.label}"`;
      const value = step.value.length > 60 ? `${step.value.length} characters of text` : step.value;
      return `Type ${value} into "${step.label}"`;
    }
  }
}
