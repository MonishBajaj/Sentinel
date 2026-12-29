import type { Run } from "@sentinel/db";

export type RunStatus = Run["status"];

export function isActive(status: RunStatus): boolean {
  return status === "queued" || status === "running";
}

const dates = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

export function formatDate(date: Date): string {
  return dates.format(date);
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}
