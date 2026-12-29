import type { RunStatus } from "@/lib/format";

const STYLES: Record<RunStatus | "confirmed" | "flaky", string> = {
  queued: "bg-page text-muted",
  running: "bg-page text-accent",
  completed: "bg-page text-ink",
  failed: "bg-bad-soft text-bad",
  cancelled: "bg-page text-muted",
  confirmed: "bg-bad-soft text-bad",
  flaky: "bg-warn-soft text-warn",
};

const LABELS: Record<keyof typeof STYLES, string> = {
  queued: "Queued",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  confirmed: "Confirmed",
  flaky: "Flaky",
};

export function Status({ value }: { value: keyof typeof STYLES }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-sm font-medium whitespace-nowrap ${STYLES[value]}`}
    >
      {value === "running" && (
        <span className="size-2 rounded-full bg-accent motion-safe:animate-pulse" />
      )}
      {LABELS[value]}
    </span>
  );
}
