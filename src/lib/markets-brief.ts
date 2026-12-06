import path from "node:path";
import type { DailyBrief, EarningsEvent, TickerBrief } from "@/lib/brief";
import { loadStoredDocument, saveStoredDocument } from "@/lib/document-store";
import type { SentimentReport } from "@/lib/sentiment";
import type { TickerValuation } from "@/lib/valuation";
import type { InsiderBrief } from "@/lib/openinsider";
import type { WhaleBrief } from "@/lib/whale-brief";

const BLOB_PATHNAME = "daily-emails/markets-latest.json";
const LOCAL_PATH = path.join(process.cwd(), ".data", "markets-latest.json");

/** Markets payload shown on the secret hosted page (latest run only). */
export type MarketsBrief = {
  generatedAt: string;
  sentiment: SentimentReport;
  tickers: TickerBrief[];
  earningsCalendar: EarningsEvent[];
  earningsUnavailable?: string[];
  insiders?: InsiderBrief;
  whales?: WhaleBrief;
  valuation?: TickerValuation[];
};

export function toMarketsBrief(brief: DailyBrief): MarketsBrief {
  return {
    generatedAt: brief.generatedAt,
    sentiment: brief.sentiment,
    tickers: brief.tickers,
    earningsCalendar: brief.earningsCalendar,
    earningsUnavailable: brief.earningsUnavailable ?? [],
    insiders: brief.insiders,
    whales: brief.whales,
    valuation: brief.valuation,
  };
}

function parseMarketsBrief(text: string): MarketsBrief | null {
  try {
    return JSON.parse(text) as MarketsBrief;
  } catch (error) {
    console.warn("markets-brief: stored brief was not valid JSON", error);
    return null;
  }
}

export async function loadMarketsBrief(): Promise<MarketsBrief | null> {
  const text = await loadStoredDocument({
    blobPathnames: [BLOB_PATHNAME],
    localPath: LOCAL_PATH,
  });
  return text ? parseMarketsBrief(text) : null;
}

/**
 * Persist the latest markets brief for the hosted page.
 * Never throws: a failed save must not block the daily email.
 */
export async function saveMarketsBrief(payload: MarketsBrief): Promise<void> {
  await saveStoredDocument({
    blobPathname: BLOB_PATHNAME,
    localPath: LOCAL_PATH,
    body: JSON.stringify(payload, null, 2),
    local: "fallback",
  });
}
