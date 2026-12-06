import { meaningfulSessionContext, type BriefBullet, type EarningsEvent } from "@/lib/brief";
import { TICKERS } from "@/lib/config";
import type { EarningsTiming } from "@/lib/earnings";
import type { MarketsBrief } from "@/lib/markets-brief";
import type { ValueStance } from "@/lib/valuation";

/** Earnings within this many days are highlighted on the markets page. */
export const EARNINGS_SOON_DAYS = 14;

export type WatchlistEarnings = {
  date: string;
  daysAway: number;
  confirmed: boolean;
  timing?: EarningsTiming;
};

/** One row of the "at a glance" watchlist table: data already in the saved brief, no fetching. */
export type WatchlistRow = {
  tickerId: string;
  label: string;
  price?: number;
  /** Negative % below the 52-week high. */
  drawdownPct?: number;
  rsi?: number;
  stance?: ValueStance;
  forwardPe?: number;
  earnings?: WatchlistEarnings;
  topSignal?: BriefBullet;
  sessionContext: string;
};

function dayNumber(isoDay: string): number {
  return Math.floor(Date.parse(`${isoDay.slice(0, 10)}T00:00:00Z`) / 86_400_000);
}

/** Whole UTC days from the brief's generation day to `date` (0 = same day). */
export function daysUntil(date: string, from: string): number {
  return dayNumber(date) - dayNumber(from);
}

/** First Actionable bullet, else the first Watch bullet; Noise is never a headline signal. */
export function topSignal(bullets: BriefBullet[] | undefined): BriefBullet | undefined {
  const list = bullets ?? [];
  return list.find((bullet) => bullet.flag === "Actionable") ?? list.find((bullet) => bullet.flag === "Watch");
}

function nextEarnings(event: EarningsEvent | undefined, generatedAt: string): WatchlistEarnings | undefined {
  if (!event?.nextDate) return undefined;
  const daysAway = daysUntil(event.nextDate, generatedAt);
  if (daysAway < 0) return undefined;
  return {
    date: event.nextDate,
    daysAway,
    confirmed: event.nextConfirmed !== false,
    ...(event.nextTiming ? { timing: event.nextTiming } : {}),
  };
}

export function buildWatchlistRows(brief: MarketsBrief): WatchlistRow[] {
  const proxies = new Map((brief.sentiment?.tickers ?? []).map((proxy) => [proxy.tickerId, proxy]));
  const valuations = new Map((brief.valuation ?? []).map((row) => [row.tickerId, row]));
  const earnings = new Map((brief.earningsCalendar ?? []).map((event) => [event.tickerId, event]));
  const sections = new Map((brief.tickers ?? []).map((section) => [section.id, section]));

  return TICKERS.map((ticker) => {
    const proxy = proxies.get(ticker.id);
    const valuation = valuations.get(ticker.id);
    const section = sections.get(ticker.id);
    const usable = proxy && !proxy.error;
    return {
      tickerId: ticker.id,
      label: ticker.label,
      ...(usable && proxy.price != null ? { price: proxy.price } : {}),
      ...(usable && proxy.drawdownFromHighPct != null ? { drawdownPct: proxy.drawdownFromHighPct } : {}),
      ...(usable && proxy.rsi14 != null ? { rsi: proxy.rsi14 } : {}),
      ...(valuation?.valueStance ? { stance: valuation.valueStance } : {}),
      ...(valuation?.forwardPe != null ? { forwardPe: valuation.forwardPe } : {}),
      earnings: nextEarnings(earnings.get(ticker.id), brief.generatedAt),
      topSignal: topSignal(section?.bullets),
      sessionContext: meaningfulSessionContext(section?.overnightOpener),
    };
  });
}

/**
 * Tickers whose earnings could not be checked. Briefs saved before this field existed
 * only report an empty calendar, which is treated as a whole-calendar outage.
 */
export function earningsUnavailable(brief: MarketsBrief): string[] {
  if (brief.earningsUnavailable) return brief.earningsUnavailable;
  if ((brief.earningsCalendar ?? []).length > 0) return [];
  return TICKERS.filter((ticker) => ticker.earningsSymbol).map((ticker) => ticker.id);
}

/** Upcoming reports inside the highlight window, soonest first. */
export function upcomingEarnings(rows: WatchlistRow[]): WatchlistRow[] {
  return rows
    .filter((row) => row.earnings && row.earnings.daysAway <= EARNINGS_SOON_DAYS)
    .sort((a, b) => a.earnings!.daysAway - b.earnings!.daysAway);
}

export function formatPrice(price: number): string {
  const digits = price >= 1000 ? 0 : 2;
  return `$${price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function formatEarningsWhen(earnings: WatchlistEarnings): string {
  const when = earnings.daysAway === 0 ? "today" : earnings.daysAway === 1 ? "tomorrow" : `in ${earnings.daysAway}d`;
  const timing = earnings.timing === "after-close" ? " · after close" : earnings.timing === "before-open" ? " · before open" : "";
  return `${when}${timing}${earnings.confirmed ? "" : " · est."}`;
}
