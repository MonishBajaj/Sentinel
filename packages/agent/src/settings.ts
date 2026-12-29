export const DEFAULT_MODEL = "claude-opus-5-6";

/** How much of the budget exploring may use. */
export const EXPLORING_SHARE = 0.4;
/** How much of what exploring left over diagnosis may use. Fixing gets the rest. */
export const DIAGNOSIS_SHARE = 0.5;

export interface AiSettings {
  budgetUsd: number;
  model: string;
}

/** AI costs money, so it stays off until someone sets a budget. */
export function readSettings(env: NodeJS.ProcessEnv = process.env): AiSettings | undefined {
  const text = env.SENTINEL_AI_BUDGET?.trim();
  if (!text) return undefined;
  const budgetUsd = Number(text);
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) {
    throw new Error("The AI budget must be an amount in US dollars, such as 1 or 0.50.");
  }
  if (budgetUsd === 0) return undefined;
  return { budgetUsd, model: env.SENTINEL_AI_MODEL?.trim() || DEFAULT_MODEL };
}
