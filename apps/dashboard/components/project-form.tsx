"use client";

import { useActionState } from "react";
import { addProject, type FormState } from "@/app/actions";
import { SubmitButton } from "./submit-button";

const FIELD = "w-full rounded-md border border-line bg-panel px-3 py-2";

export function ProjectForm() {
  const [state, action] = useActionState<FormState, FormData>(addProject, {});

  return (
    <form action={action} className="grid max-w-xl gap-4">
      <label className="grid gap-1.5">
        <span className="text-sm font-medium">Name</span>
        <input
          name="name"
          required
          maxLength={80}
          defaultValue={state.values?.name}
          className={FIELD}
        />
      </label>
      <label className="grid gap-1.5">
        <span className="text-sm font-medium">Address or folder</span>
        <input
          name="target"
          required
          maxLength={300}
          defaultValue={state.values?.target}
          placeholder="http://localhost:3000"
          aria-describedby="target-help"
          className={`${FIELD} font-mono text-sm`}
        />
        <span id="target-help" className="text-sm text-muted">
          Use the address of an app that&apos;s already running on this computer, or a folder in
          this repository, such as apps/shop, to run it in the sandbox.
        </span>
      </label>
      {state.error && (
        <p role="alert" className="text-sm text-bad">
          {state.error}
        </p>
      )}
      <div>
        <SubmitButton>Add project</SubmitButton>
      </div>
    </form>
  );
}
