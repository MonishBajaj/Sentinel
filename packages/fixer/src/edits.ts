import { createHash } from "node:crypto";
import path from "node:path";
import type { Source } from "@sentinel/diagnosis/source";
import { createTwoFilesPatch } from "diff";

const MAX_CHANGED_LINES = 150;

export interface Edit {
  file: string;
  find: string;
  replace: string;
}

export interface Change {
  file: string;
  before: string;
  after: string;
}

const TEST_FOLDER = /^(tests?|specs?|e2e|__tests__|__mocks__|__snapshots__)$/i;
const PROTECTED_FILE = [
  /\.(test|spec|cy|stories)\.[a-z]+$/i,
  /\.snap$/i,
  // Settings that could switch checks off.
  /\.config\.[a-z]+$/i,
  /^tsconfig.*\.json$/i,
  // Dependencies and scripts.
  /^package(-lock)?\.json$/i,
  /^pnpm-.*\.yaml$/i,
  /^yarn\.lock$/i,
  /^\./,
];

/** Tests, settings and dependencies. A fix that changes what it's judged by proves nothing. */
export function isProtected(file: string): boolean {
  const folders = file.split("/");
  const name = folders.pop()!;
  return (
    folders.some((folder) => TEST_FOLDER.test(folder) || folder.startsWith(".")) ||
    PROTECTED_FILE.some((pattern) => pattern.test(name))
  );
}

/** Characters that make code look different from what it does. */
const DISGUISE = /[\u202a-\u202e\u2066-\u2069]/;

/** The hash that git gives a file with this text. */
export function blobSha(text: string): string {
  const bytes = Buffer.from(text);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Applies edits in memory. Throws a message for the model if one can't be used. */
export function applyEdits(source: Source, edits: Edit[]): Change[] {
  if (edits.length === 0) throw new Error("Include at least one edit.");
  const changes = new Map<string, Change>();
  for (const edit of edits) {
    const file = path.posix.normalize(edit.file);
    const before = source.text(file);
    if (isProtected(file)) {
      throw new Error(`${file} can't be changed. Tests, settings and dependencies are off limits.`);
    }
    if (DISGUISE.test(edit.replace)) {
      throw new Error("Don't use invisible characters that change the direction of text.");
    }
    const change = changes.get(file) ?? { file, before, after: before };
    // The model sees and writes \n, whatever the file uses.
    const windows = before.includes("\r\n");
    const adapt = (text: string) => {
      const plain = text.replaceAll("\r\n", "\n");
      return windows ? plain.replaceAll("\n", "\r\n") : plain;
    };
    const find = adapt(edit.find);
    if (!find.trim()) throw new Error(`Say which code to replace in ${file}.`);
    const parts = change.after.split(find);
    if (parts.length === 1) {
      throw new Error(`"find" isn't in ${file}. Copy it exactly, without line numbers.`);
    }
    if (parts.length > 2) {
      throw new Error(`"find" is in ${file} ${parts.length - 1} times. Include more lines.`);
    }
    change.after = parts.join(adapt(edit.replace));
    changes.set(file, change);
  }
  const changed = [...changes.values()].filter(({ before, after }) => before !== after);
  if (changed.length === 0) throw new Error("These edits don't change anything.");
  return changed;
}

/** A patch for `git apply` at the root of the repository. */
export function createPatch(changes: Change[], appPath: string): string {
  const patch = changes
    .map(({ file, before, after }) => {
      const name = path.posix.join(appPath, file);
      const text = createTwoFilesPatch(`a/${name}`, `b/${name}`, before, after, "", "", {
        context: 3,
      });
      return `diff --git a/${name} b/${name}\n${text.slice(text.indexOf("--- "))}`;
    })
    .join("");
  const lines = patch.split("\n").filter((line) => /^[+-](?!\+\+ |-- )/.test(line)).length;
  if (lines > MAX_CHANGED_LINES) {
    throw new Error(
      `This changes ${lines} lines, and the limit is ${MAX_CHANGED_LINES}. Make a smaller fix.`,
    );
  }
  return patch;
}
