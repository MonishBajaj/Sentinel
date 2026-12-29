"use client";

import { PRIMARY } from "@/components/submit-button";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <>
      <h1 className="mb-2">Something went wrong</h1>
      <p className="mb-4 text-muted">
        The dashboard may not be able to reach its database. Check that Docker is running, then try
        again.
      </p>
      <button type="button" onClick={reset} className={PRIMARY}>
        Try again
      </button>
    </>
  );
}
