"use client";

import { useState, useTransition } from "react";
import { prepareRegistration } from "@/app/actions";
import { PRIMARY } from "./submit-button";

/** GitHub takes the settings of a new app from a form that is sent to its own site. */
export function RegisterButton() {
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);

  const register = () =>
    start(async () => {
      setFailed(false);
      try {
        const { url, manifest } = await prepareRegistration();
        const form = document.createElement("form");
        form.method = "post";
        form.action = url;
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = "manifest";
        field.value = manifest;
        form.append(field);
        document.body.append(form);
        form.submit();
      } catch {
        setFailed(true);
      }
    });

  return (
    <>
      <button type="button" onClick={register} disabled={pending} className={PRIMARY}>
        Create GitHub App
      </button>
      {failed && (
        <p role="alert" className="mt-3 text-sm text-bad">
          That didn&apos;t work. Reload the page and try again.
        </p>
      )}
    </>
  );
}
