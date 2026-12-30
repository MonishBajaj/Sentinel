"use server";

import { cancelRun, claimApproval, createProject, finishApproval, startRun } from "@sentinel/db";
import { openPullRequest, readApp, readLocalRepo, registration } from "@sentinel/github";
import { isLocalUrl } from "@sentinel/crawler/local-url";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb, isId } from "@/lib/db";
import { REPO_DIR, STATE_COOKIE } from "@/lib/github";

export interface FormState {
  error?: string;
  values?: { name: string; target: string };
}

export async function addProject(_: FormState, form: FormData): Promise<FormState> {
  const name = String(form.get("name") ?? "").trim();
  const target = String(form.get("target") ?? "").trim();
  const fail = (error: string) => ({ error, values: { name, target } });

  if (!name || name.length > 80) return fail("Enter a name of up to 80 characters.");
  if (!target || target.length > 300) return fail("Enter an address or a folder.");

  const isUrl = target.includes("://");
  if (isUrl && !isLocalUrl(target)) {
    return fail("Only apps on this computer can be tested, such as http://localhost:3000.");
  }
  if (!isUrl && !/^[\w@.-]+(\/[\w@.-]+)*$/.test(target)) {
    return fail("Enter a full address like http://localhost:3000, or a folder like apps/shop.");
  }

  const project = await createProject(
    getDb(),
    isUrl ? { name, url: target } : { name, appPath: target },
  );
  redirect(`/projects/${project.id}`);
}

export async function start(form: FormData) {
  const projectId = form.get("projectId");
  if (!isId(projectId)) throw new Error("Unknown project.");
  redirect(`/runs/${await startRun(getDb(), projectId)}`);
}

export async function cancel(runId: string) {
  if (!isId(runId)) throw new Error("Unknown run.");
  await cancelRun(getDb(), runId);
}

export interface ApprovalState {
  error?: string;
  pullRequest?: { number: number; url: string };
}

/** The only way to a pull request. `repo` is what the page showed when the user approved. */
export async function approve(findingId: string, repo: string): Promise<ApprovalState> {
  if (!isId(findingId)) return { error: "Unknown problem." };
  const [app, local] = await Promise.all([readApp(), readLocalRepo(REPO_DIR)]);
  if (!app) return { error: "Connect GitHub first." };
  if (!local.repo || `${local.repo.owner}/${local.repo.name}` !== repo) {
    return { error: "This folder now belongs to another repository. Reload the page." };
  }

  const approval = await claimApproval(getDb(), findingId, repo);
  if (approval.status === "open") {
    return { pullRequest: { number: approval.number, url: approval.url } };
  }
  if (approval.status === "busy") {
    return { error: "This pull request is already being opened. Reload the page in a moment." };
  }
  if (approval.status === "no-fix") return { error: "This problem has no fix that passed." };

  const { finding } = approval;
  try {
    const { diagnosis, fix } = finding;
    const pullRequest = await openPullRequest(app, local, local.repo, { finding, diagnosis, fix });
    await finishApproval(getDb(), findingId, pullRequest);
    return { pullRequest };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await finishApproval(getDb(), findingId, { error: message });
    return { error: message };
  }
}

/** Prepares the form that takes the user to GitHub to register their app. */
export async function prepareRegistration() {
  const { repo } = await readLocalRepo(REPO_DIR);
  if (!repo) throw new Error("This folder's git remote isn't on GitHub.");
  const state = crypto.randomUUID();
  // GitHub sends this back, which shows that the answer belongs to this browser's request.
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    path: "/github",
    maxAge: 3600,
  });
  return registration(repo, `http://${(await headers()).get("host")}`, state);
}
