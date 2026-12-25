/*
 * Google list prices, USD per 1M tokens, global endpoint, pay-as-you-go, before tax.
 * Read on 2026-12-24 from https://cloud.google.com/gemini-enterprise-agent-platform/generative-ai/pricing
 * Output includes thinking tokens. Prices change: check the page before a big run.
 */
export interface GeminiPrice {
  textInput: number;
  audioInput: number;
  output: number;
}

const flat = (input: number, output: number): GeminiPrice => ({
  textInput: input,
  audioInput: input,
  output,
});

/*
 * 3.6 and 3.8 Flash are half price until 2026-12-31. The standard price is used here all the same,
 * so an estimate is never too low.
 */
const GEMINI_PRICES: Readonly<Record<string, GeminiPrice>> = {
  'gemini-3.5-flash-lite': flat(0.3, 2.5),
  'gemini-3.5-flash': flat(1.5, 9),
  'gemini-3.6-flash': flat(1.5, 7.5),
  'gemini-3.8-flash': flat(1.5, 7.5),
};

/** Rupees per US dollar, about the market rate on 2026-12-23. */
export const DEFAULT_INR_PER_USD = 93;

/** The price of a model, or null when it is not in the list. */
export function geminiListPrice(model: string): GeminiPrice | null {
  return Object.hasOwn(GEMINI_PRICES, model) ? (GEMINI_PRICES[model] ?? null) : null;
}

/** Refuses a model without a price, so a run can never spend money that is not being counted. */
export function geminiPrice(model: string): GeminiPrice {
  const price = geminiListPrice(model);
  if (!price) {
    throw new Error(
      `no price for model "${model}"; add it to packages/station/src/ai/pricing.ts (known: ${Object.keys(GEMINI_PRICES).join(', ')})`,
    );
  }
  return price;
}
