import { listProjects } from "@sentinel/db";
import Link from "next/link";
import { connection } from "next/server";
import { ProjectForm } from "@/components/project-form";
import { StartButton } from "@/components/start-button";
import { Status } from "@/components/status";
import { getDb } from "@/lib/db";
import { count, formatDate } from "@/lib/format";

export default async function HomePage() {
  await connection();
  const list = await listProjects(getDb());

  return (
    <div className="grid gap-12">
      <section>
        <h1 className="mb-5">Projects</h1>
        {list.length === 0 ? (
          <p className="text-muted">No projects yet. Add one below to start testing it.</p>
        ) : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-panel">
            {list.map(({ project, run }) => (
              <li key={project.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
                <div className="min-w-0 flex-1 basis-56">
                  <Link href={`/projects/${project.id}`} className="font-medium hover:underline">
                    {project.name}
                  </Link>
                  <p className="truncate font-mono text-sm text-muted">
                    {project.appPath ?? project.url}
                  </p>
                </div>
                {run ? (
                  <Link href={`/runs/${run.id}`} className="group flex items-center gap-3 text-sm">
                    <Status value={run.status} />
                    <span className="text-muted group-hover:underline">
                      <span className={run.findings > 0 ? "font-medium text-bad" : ""}>
                        {count(run.findings, "problem")}
                      </span>
                      , {formatDate(run.createdAt)}
                    </span>
                  </Link>
                ) : (
                  <span className="text-sm text-muted">Not tested yet</span>
                )}
                <StartButton projectId={project.id} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-4">Add a project</h2>
        <ProjectForm />
      </section>
    </div>
  );
}
