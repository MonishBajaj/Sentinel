"use server";

import { cancelRun, createProject, startRun } from "@sentinel/db";
import { isLocalUrl } from "@sentinel/crawler/local-url";
import { redirect } from "next/navigation";
import { getDb, isId } from "@/lib/db";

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
