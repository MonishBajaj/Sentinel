import { cp, lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

const EXCLUDED = new Set([
  ".bench",
  ".git",
  ".next",
  ".npmrc", // often holds registry tokens
  "node_modules",
  "playwright-report",
  "test-results",
]);

export function isExcluded(name: string): boolean {
  if (EXCLUDED.has(name)) return true;
  return name.startsWith(".env") && name !== ".env.example";
}

export interface AppInfo {
  /** App path relative to the repo, with forward slashes. */
  appPath: string;
  hasBuild: boolean;
  hasTest: boolean;
  hasStart: boolean;
  usesVitest: boolean;
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export async function inspectApp(repoDir: string, requestedPath: string): Promise<AppInfo> {
  const repo = await realpath(repoDir);
  const app = await realpath(path.resolve(repo, requestedPath));
  const relative = path.relative(repo, app);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${requestedPath} is outside the repository.`);
  }
  await lstat(path.join(repo, "pnpm-lock.yaml")).catch(() => {
    throw new Error("The sandbox only supports pnpm for now: no pnpm-lock.yaml found.");
  });

  const manifest: PackageJson = JSON.parse(await readFile(path.join(app, "package.json"), "utf8"));
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const linked = Object.keys(dependencies).filter((name) =>
    dependencies[name].startsWith("workspace:"),
  );
  if (linked.length > 0) {
    throw new Error(`Workspace dependencies aren't supported yet: ${linked.join(", ")}`);
  }

  return {
    appPath: relative.split(path.sep).join("/") || ".",
    hasBuild: Boolean(manifest.scripts?.build),
    hasTest: Boolean(manifest.scripts?.test),
    hasStart: Boolean(manifest.scripts?.start),
    usesVitest: "vitest" in dependencies,
  };
}

/**
 * Copies the app, plus the files at the root of the repo that it needs to install
 * (lockfile, workspace and TypeScript config). Sibling directories are left out,
 * so an app can never read the benchmark's answer key.
 */
export async function createSnapshot(repoDir: string, appPath: string, target: string) {
  const repo = await realpath(repoDir);
  const filter = (source: string) => !isExcluded(path.basename(source));
  // Links are copied as links, so one that points outside the repo leads nowhere.
  const options = { recursive: true, verbatimSymlinks: true };

  for (const entry of await readdir(repo, { withFileTypes: true })) {
    if (isExcluded(entry.name) || (appPath !== "." && !entry.isFile())) continue;
    await cp(path.join(repo, entry.name), path.join(target, entry.name), { ...options, filter });
  }
  if (appPath !== ".") {
    const destination = path.join(target, appPath);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(repo, appPath), destination, { ...options, filter });
  }
}

/** Replaces files in a snapshot. Refuses paths that lead out of the app, also through links. */
export async function replaceFiles(appDir: string, files: Record<string, string>) {
  const root = await realpath(appDir);
  for (const [name, content] of Object.entries(files)) {
    const file = path.resolve(root, name);
    const inside = file.startsWith(root + path.sep);
    // A path without links is its own real path.
    if (!inside || (await realpath(file).catch(() => undefined)) !== file) {
      throw new Error(`${name} isn't a file in the app.`);
    }
    await writeFile(file, content);
  }
}
