export interface DomHelpers {
  /** A CSS path that finds the same element again on the same page. */
  pathTo: (element: Element) => string;
  labelOf: (element: Element) => string;
}

declare global {
  interface Window {
    __sentinel: DomHelpers;
  }
}

/** Runs in every page before the site's own code, so it can't use anything outside itself. */
export function installDomHelpers() {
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
      element.getAttribute("placeholder") ||
      (element.matches("button, a, [role=button]") ? element.textContent : "") ||
      element.getAttribute("name") ||
      element.localName;
    return text.replace(/\s+/g, " ").trim().slice(0, 80);
  };

  window.__sentinel = { pathTo, labelOf };
}
