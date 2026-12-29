import type { Page } from "playwright";

export type ControlKind = "button" | "text" | "email" | "number" | "select" | "toggle";

export interface Control {
  kind: ControlKind;
  selector: string;
  label: string;
  /** Values that aren't currently selected. Only for selects. */
  options: string[];
}

export interface Form {
  selector: string;
  label: string;
  fields: Control[];
  submit: Control;
}

export interface PageModel {
  links: string[];
  /** Controls that aren't part of a form. */
  controls: Control[];
  forms: Form[];
}

/** Lists what a user could interact with on the page right now. */
export function readPage(page: Page): Promise<PageModel> {
  // This function runs in the browser, so it can't use anything outside itself.
  return page.evaluate(() => {
    const pathTo = (element: Element): string => {
      const parts: string[] = [];
      let node: Element | null = element;
      while (node && node !== document.body) {
        const parent: Element | null = node.parentElement;
        const tag = node.localName;
        const twins = parent ? [...parent.children].filter((child) => child.localName === tag) : [];
        parts.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(node) + 1})` : tag);
        node = parent;
      }
      return ["body", ...parts].join(" > ");
    };

    const labelOf = (element: Element): string => {
      const input = element as HTMLInputElement;
      const label = input.labels?.[0];
      // Leave out the control's own text, such as the options of a wrapped select.
      const labelText = label
        ? [...label.childNodes]
            .filter((node) => node !== element && !node.contains(element))
            .map((node) => node.textContent)
            .join(" ")
        : "";
      const text =
        element.getAttribute("aria-label") ||
        labelText.trim() ||
        input.placeholder ||
        (element.matches("button") ? element.textContent : "") ||
        input.name ||
        element.localName;
      return text.replace(/\s+/g, " ").trim().slice(0, 80);
    };

    const kindOf = (element: Element): ControlKind | null => {
      if (element.matches("button, [role=button]")) return "button";
      if (element.matches("textarea")) return "text";
      if (element.matches("select")) return "select";
      if (!element.matches("input")) return null;
      const type = (element as HTMLInputElement).type;
      if (["submit", "button", "image"].includes(type)) return "button";
      if (["checkbox", "radio"].includes(type)) return "toggle";
      if (type === "number" || type === "email") return type;
      return ["text", "search", "tel", "url", "password"].includes(type) ? "text" : null;
    };

    const toControl = (element: Element): Control[] => {
      const kind = kindOf(element);
      const usable = !element.matches(":disabled, [readonly]") && element.checkVisibility();
      if (!kind || !usable) return [];
      const select = element as HTMLSelectElement;
      const options =
        kind === "select"
          ? [...select.options]
              .filter((option) => !option.disabled && option.value !== select.value)
              .map((option) => option.value)
          : [];
      return [{ kind, selector: pathTo(element), label: labelOf(element), options }];
    };

    const CONTROLS = "button, [role=button], input, select, textarea";
    const links = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")]
      .filter((link) => !link.hasAttribute("download"))
      .map((link) => link.href);

    const forms: Form[] = [];
    const inForms = new Set<Element>();
    for (const form of document.querySelectorAll("form")) {
      const elements = [...form.querySelectorAll(CONTROLS)];
      const submitElement = elements.find((element) =>
        element.matches("button:not([type]), [type=submit], [type=image]"),
      );
      const submit = submitElement ? toControl(submitElement)[0] : undefined;
      if (!submitElement || !submit) continue;
      const fields = elements.filter((element) => {
        const kind = kindOf(element);
        return kind !== null && kind !== "button";
      });
      [submitElement, ...fields].forEach((element) => inForms.add(element));
      forms.push({
        selector: pathTo(form),
        label: submit.label,
        fields: fields.flatMap(toControl),
        submit,
      });
    }

    const controls = [...document.querySelectorAll(CONTROLS)]
      .filter((element) => !inForms.has(element))
      .flatMap(toControl);
    return { links, controls, forms };
  });
}
