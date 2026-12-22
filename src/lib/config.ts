import type { JSONValue } from "ai";

export const TICKERS = [
  {
    id: "TSLA",
    label: "Tesla (TSLA)",
    query: "TSLA OR Tesla stock",
    earningsSymbol: "TSLA",
    quoteSymbol: "TSLA",
    tradingViewSymbol: "NASDAQ:TSLA",
  },
  {
    id: "MU",
    label: "Micron (MU)",
    query: "MU OR Micron Technology stock",
    earningsSymbol: "MU",
    quoteSymbol: "MU",
    tradingViewSymbol: "NASDAQ:MU",
  },
  {
    id: "META",
    label: "Meta (META)",
    query: "META OR Meta Platforms stock",
    earningsSymbol: "META",
    quoteSymbol: "META",
    tradingViewSymbol: "NASDAQ:META",
  },
  {
    id: "BTC",
    label: "Bitcoin (BTC)",
    query: "Bitcoin OR BTC crypto",
    earningsSymbol: null,
    quoteSymbol: "BTC-USD",
    tradingViewSymbol: "COINBASE:BTCUSD",
  },
  {
    id: "AVGO",
    label: "Broadcom (AVGO)",
    query: "AVGO OR Broadcom stock",
    earningsSymbol: "AVGO",
    quoteSymbol: "AVGO",
    tradingViewSymbol: "NASDAQ:AVGO",
  },
  {
    id: "CRCL",
    label: "Circle (CRCL)",
    query: "CRCL OR Circle Internet Group stock",
    earningsSymbol: "CRCL",
    quoteSymbol: "CRCL",
    tradingViewSymbol: "NYSE:CRCL",
  },
  {
    id: "SPCX",
    label: "SpaceX (SPCX)",
    query: "SPCX OR SpaceX stock OR Space Exploration Technologies",
    earningsSymbol: "SPCX",
    quoteSymbol: "SPCX",
    tradingViewSymbol: "NASDAQ:SPCX",
  },
  {
    id: "MSFT",
    label: "Microsoft (MSFT)",
    query: "MSFT OR Microsoft stock",
    earningsSymbol: "MSFT",
    quoteSymbol: "MSFT",
    tradingViewSymbol: "NASDAQ:MSFT",
  },
] as const;

export type TickerConfig = (typeof TICKERS)[number];

/** How headlines refer to a ticker: its symbol and company name, e.g. ["TSLA", "Tesla"]. */
export function tickerNames(ticker: TickerConfig): string[] {
  return [ticker.id, ticker.label.split(" (")[0]];
}

/** Ticker headlines fetched before duplicates are removed, and kept after. */
export const TICKER_NEWS_POOL = 40;
export const TICKER_NEWS_LIMIT = 8;

/**
 * Sector / theme ETFs on the markets page.
 * Ordered as comparison pairs: thematic tech, then rate-sensitive, then risk-on/off.
 * `names` are well-known constituents or stand-ins for the sleeve — holdings change.
 */
export const SECTORS = [
  {
    id: "WQTM",
    label: "Quantum",
    name: "WisdomTree Quantum Computing",
    tradingViewSymbol: "CBOE:WQTM",
    blurb: "Hardware and software for quantum computers, plus large tech firms with a quantum program.",
    names: ["IonQ", "D-Wave", "IBM", "Microsoft"],
  },
  {
    id: "SMH",
    label: "Semiconductors",
    name: "VanEck Semiconductor ETF",
    tradingViewSymbol: "NASDAQ:SMH",
    blurb: "Chip designers, foundries, and equipment makers under AI, phones, and data centers.",
    names: ["Nvidia", "TSMC", "Broadcom", "AMD"],
  },
  {
    id: "IGV",
    label: "Software",
    name: "iShares Expanded Tech-Software",
    tradingViewSymbol: "CBOE:IGV",
    blurb: "Cloud apps, cybersecurity, and developer tools — software platforms, not the chipmakers.",
    names: ["Microsoft", "Palantir", "Palo Alto", "Salesforce"],
  },
  {
    id: "XLE",
    label: "Energy",
    name: "Energy Select Sector SPDR",
    tradingViewSymbol: "AMEX:XLE",
    blurb: "S&P 500 oil, gas, and energy infrastructure — producers, refiners, and drillers.",
    names: ["ExxonMobil", "Chevron", "ConocoPhillips", "SLB"],
  },
  {
    id: "XLF",
    label: "Financials",
    name: "Financial Select Sector SPDR",
    tradingViewSymbol: "AMEX:XLF",
    blurb: "Money-center banks, payment networks, and insurers in the S&P 500 financials sleeve.",
    names: ["JPMorgan", "Berkshire", "Visa", "Bank of America"],
  },
  {
    id: "XLU",
    label: "Utilities",
    name: "Utilities Select Sector SPDR",
    tradingViewSymbol: "AMEX:XLU",
    blurb: "Regulated electric and gas utilities, plus power producers tied to data-center demand.",
    names: ["NextEra", "Southern Co.", "Duke", "Constellation"],
  },
  {
    id: "XLY",
    label: "Discretionary",
    name: "Consumer Discretionary Select Sector SPDR",
    tradingViewSymbol: "AMEX:XLY",
    blurb: "What households spend when they feel flush: retail, cars, restaurants, and travel.",
    names: ["Amazon", "Tesla", "Home Depot", "McDonald's"],
  },
  {
    id: "XLP",
    label: "Staples",
    name: "Consumer Staples Select Sector SPDR",
    tradingViewSymbol: "AMEX:XLP",
    blurb: "Food, household goods, and discount retail that tend to hold up when consumers trade down.",
    names: ["Walmart", "Costco", "Coca-Cola", "P&G"],
  },
  {
    id: "IWM",
    label: "Small caps",
    name: "iShares Russell 2000",
    tradingViewSymbol: "AMEX:IWM",
    blurb: "About 2,000 smaller US companies. No mega-caps; weights stay tiny and names rotate.",
    names: ["Brinker (Chili's)", "Compass", "JFrog", "Moog"],
  },
] as const;

export type SectorConfig = (typeof SECTORS)[number];

/** Tickers that receive session context on the hosted markets page. */
export function isOvernightTicker(
  ticker: TickerConfig & { inOvernight?: boolean },
): boolean {
  return ticker.inOvernight !== false;
}

/** Local/dev fallback when MARKETS_PAGE_SECRET is unset (never used in production). */
export const DEV_MARKETS_PAGE_SECRET = "dev-markets-secret";

export function getMarketsPageSecret(): string | null {
  const fromEnv = process.env.MARKETS_PAGE_SECRET?.trim();
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV !== "production") return DEV_MARKETS_PAGE_SECRET;
  return null;
}

/** Public site origin for email deep links. */
export function getAppBaseUrl(): string | null {
  const explicit = process.env.APP_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");

  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production) {
    return production.startsWith("http")
      ? production.replace(/\/$/, "")
      : `https://${production.replace(/\/$/, "")}`;
  }

  const vercel = process.env.VERCEL_URL?.trim();
  if (vercel) {
    return vercel.startsWith("http")
      ? vercel.replace(/\/$/, "")
      : `https://${vercel.replace(/\/$/, "")}`;
  }

  if (process.env.NODE_ENV !== "production") {
    return "http://localhost:3000";
  }

  return null;
}

/** Secret markets brief URL for the email CTA, or null if not configured. */
export function getMarketsPageUrl(): string | null {
  const secret = getMarketsPageSecret();
  const base = getAppBaseUrl();
  if (!secret || !base) return null;
  return `${base}/markets/${encodeURIComponent(secret)}`;
}

export const PEOPLE = [
  { id: "karpathy", name: "Andrej Karpathy", query: "Andrej Karpathy", pickCount: 1 },
  { id: "huang", name: "Jensen Huang", query: "Jensen Huang NVIDIA", pickCount: 1 },
  { id: "karp", name: "Alex Karp", query: "Alex Karp Palantir", pickCount: 1 },
  { id: "altman", name: "Sam Altman", query: "Sam Altman OpenAI", pickCount: 1 },
  {
    id: "musk",
    name: "Elon Musk",
    query: "Elon Musk",
    pickCount: 2,
    social: "x",
    handle: "elonmusk",
  },
  {
    id: "trump",
    name: "Donald Trump",
    query: "Donald Trump",
    pickCount: 2,
    social: "truth",
    handle: "realDonaldTrump",
  },
] as const;

export type PersonConfig = (typeof PEOPLE)[number];

/** Headlines fetched per person, before keeping those that quote or attribute a statement to them */
export const PERSON_NEWS_POOL = 100;

/** Attributed headlines kept per person so the model can pick one market-moving remark */
export const PERSON_NEWS_LIMIT = 24;

/** Own posts kept per social account for the model to choose from */
export const SOCIAL_POST_LIMIT = 40;

export function personPickCount(person: PersonConfig): number {
  return person.pickCount;
}

export function personSocial(
  person: PersonConfig,
): "x" | "truth" | undefined {
  if ("social" in person && (person.social === "x" || person.social === "truth")) {
    return person.social;
  }
  return undefined;
}

export function personHandle(person: PersonConfig): string | undefined {
  if ("handle" in person && typeof person.handle === "string") {
    return person.handle;
  }
  return undefined;
}

/** Google Trends RSS regions shown in the daily brief */
export const TREND_REGIONS = [
  { id: "us", label: "United States", geo: "US", limit: 10 },
  /** Pool size; the brief keeps the 3 most important after the English pass */
  { id: "thailand", label: "Thailand", geo: "TH", limit: 6 },
] as const;

export type TrendRegionId = (typeof TREND_REGIONS)[number]["id"];

/** Subreddits in the daily brief. Highest-scoring posts from the last 24 hours, no LLM. */
export const REDDIT_SUBREDDITS = [
  { id: "pics", limit: 6 },
  { id: "generativeAI", limit: 6 },
  { id: "CursedAI", limit: 6 },
  { id: "aiArt", limit: 6 },
] as const;

export type RedditSubredditId = (typeof REDDIT_SUBREDDITS)[number]["id"];

/** Exact GA4 account/property pairs in the operations email (display order). */
export const GA_ACCOUNTS = [
  { accountId: "292152311", propertyId: "414858018", label: "uwhmap.com" },
  { accountId: "390992554", propertyId: "532595081", label: "greetingcardfun.com" },
  { accountId: "220211668", propertyId: "376889710", label: "tvroulette.app" },
  { accountId: "344920077", propertyId: "477168801", label: "restaurantroulette.app" },
] as const;

/** Cloud Billing account shown in the daily email (covers both GCP projects). */
export const GCP_BILLING_ACCOUNT = {
  id: "016802-8E2106-038F4F",
  label: "Greeting Card Fun & Restaurant Roulette",
  reportsUrl:
    "https://console.cloud.google.com/billing/016802-8E2106-038F4F/reports;timeRange=THIS_MONTH",
} as const;

export type GcpBillingAccountConfig = {
  id: string;
  label: string;
  reportsUrl: string;
};

export type GaAccountId = (typeof GA_ACCOUNTS)[number]["accountId"];

/** Best writing of the models Vercel's free AI Gateway tier allowed when compared on live headlines (2026-12-22). */
export const DEFAULT_MODEL = "openai/gpt-5.2";

/** The Gateway answers with this model when the main one is rate limited, refused, or down. */
export const FALLBACK_MODEL = "google/gemini-2.5-flash";

/** Gemini's thinking would use up the output caps, so it runs without it. */
const GOOGLE_OPTIONS = { thinkingConfig: { thinkingBudget: 0 } };

/** Flag metrics in the daily email when used/limit is at or above this % */
export const USAGE_WATCH_THRESHOLD = 50;

/** Configured rolling 30-day AI spend reference, not a provider/free-credit cap. */
export const AI_GATEWAY_30_DAY_BUDGET_USD = 5;

/** Hobby Blob included storage (1 GB, SI) for near-limit watch */
export const BLOB_HOBBY_STORAGE_BYTES = 1_000_000_000;

/** Hobby Blob Data Transfer included (10 GB, SI). */
export const BLOB_HOBBY_DATA_TRANSFER_BYTES = 10_000_000_000;

/** Hobby Blob included operations over the rolling 30-day window. */
export const BLOB_HOBBY_SIMPLE_OPS = 10_000;
export const BLOB_HOBBY_ADVANCED_OPS = 2_000;

/** Hobby Fast Data Transfer included (100 GB, SI — matches the Usage dashboard) */
export const HOBBY_FAST_DATA_TRANSFER_BYTES = 100_000_000_000;

/** Hobby Edge Requests included */
export const HOBBY_EDGE_REQUESTS = 1_000_000;

/** Hobby Function Invocations included */
export const HOBBY_FUNCTION_INVOCATIONS = 1_000_000;

export function getModel() {
  return process.env.AI_MODEL?.trim() || DEFAULT_MODEL;
}

/** Low reasoning fits the 60-second deadline and output caps. */
export function getBriefModelSettings(model = getModel()): {
  model: string;
  reasoning?: "low";
  providerOptions: Record<string, Record<string, JSONValue>>;
} {
  if (model.startsWith("google/")) {
    return { model, providerOptions: { google: GOOGLE_OPTIONS } };
  }
  return {
    model,
    reasoning: "low" as const,
    providerOptions: { gateway: { models: [FALLBACK_MODEL] }, google: GOOGLE_OPTIONS },
  };
}

/** Must match the connected Blob store; public preserves existing installations. */
export function getBlobAccess(): "public" | "private" {
  const access = process.env.BLOB_ACCESS?.trim() || "public";
  if (access !== "public" && access !== "private") {
    throw new Error("BLOB_ACCESS must be public or private");
  }
  return access;
}

export function getEmailTo() {
  return process.env.EMAIL_TO?.trim() || "streethouse4@gmail.com";
}

export function getEmailFrom() {
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) {
    throw new Error("EMAIL_FROM is required");
  }

  // Allow either "noreply@domain.com" or a full "Name <noreply@domain.com>" value.
  if (from.includes("<") && from.includes(">")) {
    return from;
  }

  return `Daily Emails <${from}>`;
}
