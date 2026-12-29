import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isExcluded } from "@sentinel/sandbox/snapshot";
import type { CodeLocation } from "./types.ts";

const MAX_FILE_BYTES = 200_000;
const MAX_FILES = 5_000;
const MAX_LINES = 400;
const MAX_MATCHES = 60;
const MAX_LISTED = 400;

/**
 * An app's source code, loaded into memory. Nothing else can be reached through it, so no
 * path the model makes up leads to a secret or to another folder.
 */
export class Source {
  readonly #texts: Map<string, string>;
  readonly #files: Map<string, string[]>;

  constructor(files: Map<string, string>) {
    this.#texts = files;
    this.#files = new Map([...files].map(([name, text]) => [name, text.split(/\r?\n/)]));
  }

  /** Leaves out the same files as the sandbox, such as `.env`, and anything that isn't text. */
  static async load(appDir: string): Promise<Source> {
    const files = new Map<string, string>();
    const visit = async (folder: string) => {
      const entries = await readdir(path.join(appDir, folder), { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (isExcluded(entry.name)) continue;
        const name = path.posix.join(folder, entry.name);
        // Links are skipped, because they can point outside the app.
        if (entry.isDirectory()) await visit(name);
        if (!entry.isFile() || files.size >= MAX_FILES) continue;
        const file = path.join(appDir, name);
        if ((await stat(file)).size > MAX_FILE_BYTES) continue;
        const text = await readFile(file, "utf8");
        if (!text.includes("\0")) files.set(name, text);
      }
    };
    await visit("");
    return new Source(files);
  }

  list(): string {
    const names = [...this.#files.keys()];
    const more = names.length > MAX_LISTED ? `\n(and ${names.length - MAX_LISTED} more)` : "";
    return names.slice(0, MAX_LISTED).join("\n") + more;
  }

  #get(file: string): string[] {
    const lines = this.#files.get(path.posix.normalize(file));
    if (!lines) throw new Error(`There is no file called ${file}.`);
    return lines;
  }

  /** A whole file, exactly as it is on disk. */
  text(file: string): string {
    this.#get(file);
    return this.#texts.get(path.posix.normalize(file))!;
  }

  read(file: string, fromLine: number): string {
    const lines = this.#get(file);
    const start = Math.max(1, fromLine);
    const shown = lines.slice(start - 1, start - 1 + MAX_LINES);
    const end = start + shown.length - 1;
    const rest = end < lines.length ? `\n(${lines.length - end} more lines)` : "";
    return shown.map((line, index) => `${start + index}: ${line}`).join("\n") + rest;
  }

  search(text: string): string {
    const needle = text.toLowerCase();
    if (!needle.trim()) throw new Error("Search for some text.");
    const matches: string[] = [];
    for (const [file, lines] of this.#files) {
      lines.forEach((line, index) => {
        if (line.toLowerCase().includes(needle)) {
          matches.push(`${file}:${index + 1}: ${line.trim().slice(0, 200)}`);
        }
      });
    }
    if (matches.length === 0) return "No matches.";
    const more = matches.length > MAX_MATCHES ? `\n(${matches.length - MAX_MATCHES} more)` : "";
    return matches.slice(0, MAX_MATCHES).join("\n") + more;
  }

  /** Finds quoted code, so line numbers come from the file and not from the model. */
  locate(file: string, code: string): CodeLocation {
    const lines = this.#get(file);
    const wanted = code
      .replace(/^\s*\n|\n\s*$/g, "")
      .split(/\r?\n/)
      .map((line) => line.trim());
    if (!wanted.some(Boolean)) throw new Error("Quote the code that causes the problem.");
    const starts = lines
      .map((_, index) => index)
      .filter((start) => wanted.every((line, offset) => lines[start + offset]?.trim() === line));
    if (starts.length === 0) {
      throw new Error(
        `That code isn't in ${file}. Copy whole lines exactly, without line numbers.`,
      );
    }
    if (starts.length > 1) {
      throw new Error(`That code is in ${file} ${starts.length} times. Include more lines.`);
    }
    const [start] = starts;
    const end = start + wanted.length;
    return {
      file: path.posix.normalize(file),
      startLine: start + 1,
      endLine: end,
      code: lines.slice(start, end).join("\n"),
    };
  }
}
