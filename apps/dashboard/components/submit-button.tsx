"use client";

import { useFormStatus } from "react-dom";

export const PRIMARY =
  "cursor-pointer rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-ink hover:opacity-90 disabled:cursor-default disabled:opacity-60";

export function SubmitButton({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={PRIMARY}>
      {children}
    </button>
  );
}
