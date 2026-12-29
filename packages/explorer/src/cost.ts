/** US dollars per million tokens. Check https://claude.com/pricing before relying on these. */
interface Price {
  input: number;
  output: number;
  cacheRead: number;
}

const PRICES: Record<string, Price> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
};

/** For a model that isn't listed, so an unknown price is over-counted and never under-counted. */
const HIGHEST: Price = { input: 10, output: 50, cacheRead: 1 };
const CACHE_WRITE = 1.25;

/** Real text is usually 3 to 4 characters per token. A low number makes the estimate safe. */
const CHARS_PER_TOKEN = 2;

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
  /** One entry per attempt. More than one if a safety check declined the first. */
  iterations?: ({ model?: string | null } & Omit<Usage, "iterations">)[] | null;
}

export interface Totals {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Keeps spending under a limit by checking the worst case before each request. */
export class Budget {
  readonly totals: Totals = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0 };
  readonly limitUsd: number;
  readonly #price: Price;
  /** Size of the conversation at the last response. */
  #knownTokens = 0;

  constructor(limitUsd: number, model: string) {
    this.limitUsd = limitUsd;
    this.#price = PRICES[model] ?? HIGHEST;
  }

  get usedShare(): number {
    return this.totals.costUsd / this.limitUsd;
  }

  record(model: string, usage: Usage) {
    // The top-level numbers leave out declined attempts, which can still cost money.
    const attempts = usage.iterations?.length ? usage.iterations : [usage];
    for (const attempt of attempts) {
      this.#add(("model" in attempt && attempt.model) || model, attempt);
    }
    this.#knownTokens =
      usage.input_tokens +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.output_tokens;
  }

  #add(model: string, usage: Omit<Usage, "iterations">) {
    // A fallback model can answer instead, at its own price.
    const price = PRICES[model] ?? HIGHEST;
    const written = usage.cache_creation_input_tokens ?? 0;
    const cached = usage.cache_read_input_tokens ?? 0;
    this.totals.inputTokens += usage.input_tokens + written + cached;
    this.totals.cachedTokens += cached;
    this.totals.outputTokens += usage.output_tokens;
    this.totals.costUsd +=
      (usage.input_tokens * price.input +
        written * price.input * CACHE_WRITE +
        cached * price.cacheRead +
        usage.output_tokens * price.output) /
      1e6;
  }

  /**
   * How many output tokens the next request can use if all of its input has to be
   * paid for in full. Zero or less means it can't be afforded.
   */
  affordableOutput(newChars: number): number {
    const inputTokens = this.#knownTokens + newChars / CHARS_PER_TOKEN;
    const inputCost = (inputTokens * this.#price.input * CACHE_WRITE) / 1e6;
    const left = this.limitUsd - this.totals.costUsd - inputCost;
    return Math.floor((left * 1e6) / this.#price.output);
  }
}
