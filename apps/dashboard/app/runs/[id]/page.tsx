import { getRunSnapshot } from "@sentinel/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { RunView } from "@/components/run-view";
import { getDb, isId } from "@/lib/db";
import { getGitHubTarget } from "@/lib/github";

interface Props {
  params: Promise<{ id: string }>;
}

const load = cache(async (id: string) => (isId(id) ? getRunSnapshot(getDb(), id) : undefined));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const run = await load((await params).id);
  return { title: run && `Run of ${run.project.name}` };
}

export default async function RunPage({ params }: Props) {
  const run = await load((await params).id);
  if (!run) notFound();
  // The key gives each run its own live connection when moving between runs.
  return <RunView key={run.id} initial={run} github={await getGitHubTarget()} />;
}
