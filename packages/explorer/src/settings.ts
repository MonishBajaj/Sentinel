import { DEFAULT_MODEL } from "./explore.ts";

export interface AiSettings {
  budgetUsd: number;
  model: string;
}

/** The AI explorer costs money, so it stays off until someone sets a budget. */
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
