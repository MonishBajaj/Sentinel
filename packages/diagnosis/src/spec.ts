import type { Finding, Step } from "@sentinel/crawler";

/** How the test finds the element of a step. */
export type Target = { role: string; name: string } | { selector: string };
export type TestStep = Step & { element?: Target };

export type ControlState = "enabled" | "disabled" | "visible" | "absent";

/** What has to be true once the problem is fixed. Plain data, so it can't do anything else. */
export interface Checks {
  /** Text on the page, in this order. */
  shows: string[];
  /** Text that must not be on the page. */
  hides: string[];
  controls: { role: string; name: string; state: ControlState }[];
  requests: { method: string; path: string; times: number }[];
}

export interface Spec {
  source: string;
  /** Lines that hold a check. A failure anywhere else means the steps didn't work. */
  checkLines: number[];
}

/** Every value from the app or the model goes through here, so it can only be a string. */
const text = (value: string) => JSON.stringify(value).replace(/[\u2028\u2029]/g, " ");

const escape = (value: string) => value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

function pattern(parts: string[]): string {
  const sources = parts.map((part) => part.trim().split(/\s+/).map(escape).join("\\s+"));
  return `/${sources.join("[\\s\\S]*")}/`;
}

function locate(target: Target): string {
  if ("selector" in target) return `page.locator(${text(target.selector)})`;
  return `page.getByRole(${text(target.role)}, { name: ${text(target.name)}, exact: true })`;
}

function renderStep(step: TestStep): string {
  if (step.type === "visit") return `await page.goto(${text(step.path)});`;
  const element = locate(step.element ?? step);
  switch (step.type) {
    case "click":
      return `await ${element}.click();`;
    case "double-click":
      return `await ${element}.dblclick();`;
    case "fill":
      return `await ${element}.fill(${text(step.value)});`;
    case "select":
      return `await ${element}.selectOption(${text(step.value)});`;
  }
}

/** A failing request, such as "POST /api/orders". Ids in the path were replaced by ":id". */
const REQUEST = /^([A-Z]+) (\/.*)$/;

/** Checks that the error itself is gone. Nobody has to think of this one. */
function renderErrorCheck(finding: Finding): { setup: string[]; check: string } | undefined {
  if (finding.kind === "wrong-behavior") return undefined;
  const check = "expect(errors).toEqual([]);";
  const request = REQUEST.exec(finding.target);
  if (request) {
    const [, method, path] = request;
    // A server that crashed on bad input may well answer it with a 4xx once it's fixed.
    const lowest = finding.kind === "http-5xx" ? 500 : 400;
    const matcher = `/^${path.split(":id").map(escape).join("[^/]+")}$/`;
    return {
      setup: [
        `const errors: string[] = [];`,
        `page.on("response", (response) => {`,
        `  const { pathname } = new URL(response.url());`,
        `  const wanted = response.request().method() === ${text(method)} && ${matcher}.test(pathname);`,
        `  if (wanted && response.status() >= ${lowest}) errors.push(\`\${pathname}: \${response.status()}\`);`,
        `});`,
      ],
      check,
    };
  }
  const listen =
    finding.kind === "uncaught-exception"
      ? `page.on("pageerror", (error) => errors.push(error.message));`
      : `page.on("console", (entry) => entry.type() === "error" && errors.push(entry.text()));`;
  return { setup: [`const errors: string[] = [];`, listen], check };
}

function renderControl({ role, name, state }: Checks["controls"][number]): string {
  const assertion = {
    enabled: "toBeEnabled()",
    disabled: "toBeDisabled()",
    visible: "toBeVisible()",
    absent: "toHaveCount(0)",
  }[state];
  return `await expect(${locate({ role, name })}).${assertion};`;
}

/** Writes a Playwright test that repeats the steps and then checks the correct behaviour. */
export function renderSpec(
  name: string,
  finding: Finding,
  steps: TestStep[],
  checks: Checks,
): Spec {
  const errors = renderErrorCheck(finding);
  const setup = [...(errors?.setup ?? [])];
  const asserts: string[] = [];

  if (checks.shows.length > 0) {
    const wanted = checks.shows.length === 1 ? text(checks.shows[0]) : pattern(checks.shows);
    asserts.push(
      `await expect(page.locator("body")).toContainText(${wanted}, { useInnerText: true });`,
    );
  }
  asserts.push(...checks.controls.map(renderControl));
  asserts.push(
    ...checks.hides.map(
      (item) =>
        `await expect(page.locator("body")).not.toContainText(${text(item)}, { useInnerText: true });`,
    ),
  );
  if (errors) asserts.push(errors.check);
  const waits: string[] = [];
  checks.requests.forEach(({ method, path, times }, index) => {
    const name = `requests${index === 0 ? "" : index + 1}`;
    setup.push(
      `const ${name}: string[] = [];`,
      `page.on("request", (request) => {`,
      `  const { pathname } = new URL(request.url());`,
      `  if (request.method() === ${text(method)} && pathname === ${text(path)}) ${name}.push(pathname);`,
      `});`,
    );
    if (index === 0) waits.push(`// Leaves time for a request that shouldn't happen.`);
    if (index === 0) waits.push(`await page.waitForTimeout(500);`);
    waits.push(`expect(${name}).toHaveLength(${times});`);
  });

  const title = finding.message
    .split("\n")[0]
    .replace(/[\u2028\u2029\r]/g, " ")
    .slice(0, 200);
  const lines = [
    `import { expect, test } from "@playwright/test";`,
    ``,
    `// Fails while this problem is there: ${title}`,
    `test(${text(name)}, async ({ page }) => {`,
    ...[...setup, ...(setup.length > 0 ? [""] : [])].map((line) => line && `  ${line}`),
    ...steps.map((step) => `  ${renderStep(step)}`),
    ``,
  ];
  const first = lines.length + 1;
  lines.push(...[...asserts, ...waits].map((line) => `  ${line}`), `});`, ``);
  const checkLines = Array.from({ length: asserts.length + waits.length }, (_, i) => first + i);
  return { source: lines.join("\n"), checkLines };
}
