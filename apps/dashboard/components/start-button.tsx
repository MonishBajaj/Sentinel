import { start } from "@/app/actions";
import { SubmitButton } from "./submit-button";

export function StartButton({ projectId }: { projectId: string }) {
  return (
    <form action={start}>
      <input type="hidden" name="projectId" value={projectId} />
      <SubmitButton>Start run</SubmitButton>
    </form>
  );
}
