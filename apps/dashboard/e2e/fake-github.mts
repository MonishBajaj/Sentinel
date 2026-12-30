import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { startFakeGitHub } from "@sentinel/github/testing";

const [port, dir] = process.argv.slice(2);
// Left over from the last time these tests ran.
rmSync(dir, { recursive: true, force: true });
const repo = path.join(dir, "repo");
mkdirSync(repo, { recursive: true });
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
git("init", "--quiet");
git("remote", "add", "origin", "https://github.com/acme/shop.git");
git("config", "user.name", "Ada");
git("config", "user.email", "ada@example.com");

await startFakeGitHub(
  "acme/shop",
  { "x.txt": "old line\n" },
  { port: Number(port), installed: false },
);
console.log("ready");
