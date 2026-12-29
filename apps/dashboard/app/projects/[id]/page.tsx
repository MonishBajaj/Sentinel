import { getProject } from "@sentinel/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { StartButton } from "@/components/start-button";
import { Status } from "@/components/status";
import { getDb, isId } from "@/lib/db";
import { formatDate, formatDuration } from "@/lib/format";

interface Props {
  params: Promise<{ id: string }>;
}

const load = cache(async (id: string) => (isId(id) ? getProject(getDb(), id) : undefined));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await load((await params).id))?.project.name };
}

export default async function ProjectPage({ params }: Props) {
  const data = await load((await params).id);
  if (!data) notFound();
  const { project, history } = data;

  return (
    <>
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1>{project.name}</h1>
          <p className="font-mono text-sm break-all text-muted">{project.appPath ?? project.url}</p>
        </div>
        <StartButton projectId={project.id} />
      </div>

      <h2 className="mb-3">Runs</h2>
      {history.length === 0 ? (
        <p className="text-muted">No runs yet. Start one to see what Sentinel finds.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-panel">
          <table className="w-full text-left text-sm whitespace-nowrap">
            <thead className="border-b border-line text-muted">
              <tr>
                {["Started", "Status", "Problems", "Pages", "Actions", "Crawl time"].map(
                  (title) => (
                    <th key={title} scope="col" className="px-4 py-2.5 font-medium">
                      {title}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {history.map(({ run, findings }) => (
                <tr key={run.id}>
                  <td className="px-4 py-2.5">
                    <Link
                      href={`/runs/${run.id}`}
                      className="font-medium text-accent hover:underline"
                    >
                      {formatDate(run.createdAt)}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5">
                    <Status value={run.status} />
                  </td>
                  <td className={`px-4 py-2.5 ${findings > 0 ? "font-medium text-bad" : ""}`}>
                    {findings}
                  </td>
                  <td className="px-4 py-2.5">{run.stats?.pages ?? "–"}</td>
                  <td className="px-4 py-2.5">{run.stats?.actions ?? "–"}</td>
                  <td className="px-4 py-2.5">
                    {run.stats ? formatDuration(run.stats.durationMs) : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
