import type { Page } from "playwright";
import type {} from "@sentinel/crawler/browser";

export interface Ref {
  selector: string;
  label: string;
}

export interface PageText {
  /** The visible page as text. Things the explorer can use start with a number, like [3]. */
  text: string;
  refs: Ref[];
}

/** Turns what a person would see into compact text, in reading order. */
export function readPageText(page: Page): Promise<PageText> {
  // This function runs in the browser, so it can't use anything outside itself.
  return page.evaluate(() => {
    const { pathTo, labelOf } = window.__sentinel;
    const refs: Ref[] = [];
    const lines: string[] = [];
    let line = "";
    const flush = () => {
      const text = line.replace(/\s+/g, " ").trim();
      if (text) lines.push(text);
      line = "";
    };
    const quote = (text: string) =>
      JSON.stringify(text.length > 200 ? `${text.slice(0, 200)}…` : text);
    const ref = (element: Element) => {
      refs.push({ selector: pathTo(element), label: labelOf(element) });
      return `[${refs.length}]`;
    };

    const describe = (element: Element): string | null => {
      // Not for forms: a field called "name" would hide the form's own properties.
      if (!element.matches("a, button, [role=button], input, textarea, select, img")) return null;
      const label = labelOf(element);
      const off = element.matches(":disabled") ? " (disabled)" : "";
      if (element.matches("button, [role=button], input[type=submit], input[type=button]")) {
        return `${ref(element)} button ${quote(label)}${off}`;
      }
      if (element instanceof HTMLSelectElement) {
        const options = [...element.options].slice(0, 20).map((option) => quote(option.label));
        const selected = element.selectedOptions[0]?.label ?? "";
        return `${ref(element)} select ${quote(label)}${off} is ${quote(selected)}, options: ${options.join(", ")}`;
      }
      if (element instanceof HTMLInputElement && ["checkbox", "radio"].includes(element.type)) {
        return `${ref(element)} ${element.type} ${quote(label)}${off} is ${element.checked ? "on" : "off"}`;
      }
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        if (element.type === "hidden") return null;
        return `${ref(element)} input ${quote(label)}${off} is ${quote(element.value)}`;
      }
      if (element instanceof HTMLAnchorElement && element.href) {
        const text = (element.textContent || label).replace(/\s+/g, " ").trim();
        const url = new URL(element.href);
        const target = url.origin === location.origin ? url.pathname + url.search : "another site";
        return `${ref(element)} link ${quote(text)} to ${target}`;
      }
      if (element instanceof HTMLImageElement && element.alt) {
        const broken = element.complete && element.naturalWidth === 0;
        return `image ${quote(element.alt)}${broken ? " (failed to load)" : ""}`;
      }
      return null;
    };

    const walk = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        line += node.textContent;
        return;
      }
      if (!(node instanceof Element) || node.matches("script, style, noscript, template, svg"))
        return;
      if (!node.checkVisibility()) return;
      const description = describe(node);
      if (description) {
        flush();
        lines.push(description);
        return;
      }
      const inline = getComputedStyle(node).display.startsWith("inline");
      if (!inline) flush();
      if (/^h[1-6]$/.test(node.localName)) line += "# ";
      node.childNodes.forEach(walk);
      if (!inline) flush();
    };
    walk(document.body);
    flush();
    return { text: lines.join("\n"), refs };
  });
}

/** Removes reference numbers and line breaks, so text can be compared between visits. */
export function flatten(text: string): string {
  return text
    .replace(/\[\d+\] /g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Explains why a page doesn't show the claimed evidence. Undefined if it does. */
export function findMismatch(
  text: string,
  { evidence, absent }: { evidence: string[]; absent: string[] },
): string | undefined {
  const page = flatten(text);
  let position = 0;
  for (const item of evidence.map(flatten)) {
    const index = page.indexOf(item, position);
    if (index === -1) {
      return page.includes(item)
        ? `"${item}" isn't there after the text listed before it`
        : `"${item}" isn't on the page`;
    }
    position = index + item.length;
  }
  const unwanted = absent.map(flatten).find((item) => page.includes(item));
  return unwanted === undefined ? undefined : `"${unwanted}" is on the page`;
}
