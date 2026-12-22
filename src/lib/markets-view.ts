import { meaningfulSessionContext, type BriefBullet, type EarningsEvent, type TickerBrief } from "@/lib/brief";
import { TICKERS } from "@/lib/config";
import type { EarningsTiming } from "@/lib/earnings";
import type { MarketsBrief } from "@/lib/markets-brief";
import { formatHumanDate } from "@/lib/dates";
import { formatMultiple, hasValuationMetrics, valueStanceFor, type ValueStance } from "@/lib/valuation";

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
  /** The numbers behind the stance, or why there is none. */
  stanceBasis?: string;
  earnings?: WatchlistEarnings;
  /** Shown when there is no upcoming date: "Not announced", "Unavailable", or "—" for assets without earnings. */
  earningsNote: string;
  topSignal?: BriefBullet;
  /** Shown when there is no top signal. */
  signalNote: string;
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

/** Stand-in bullets saved when a feed was empty or down; they are messages, not headlines. */
const PLACEHOLDER_BULLET = /^(News feed unavailable|No material headlines)\b/;

/** Split a ticker's bullets for display, with a plain message when nothing stands out. */
export function tickerNews(section: TickerBrief | undefined): {
  signal: BriefBullet[];
  noise: BriefBullet[];
  emptyMessage: string;
} {
  const bullets = section?.bullets ?? [];
  const placeholder = bullets.find((bullet) => !bullet.sourceUrl && PLACEHOLDER_BULLET.test(bullet.text));
  const real = bullets.filter((bullet) => bullet !== placeholder);
  return {
    signal: real.filter((bullet) => bullet.flag !== "Noise"),
    noise: real.filter((bullet) => bullet.flag === "Noise"),
    emptyMessage:
      real.length > 0
        ? "Only low-signal coverage in the last 24 hours."
        : (placeholder?.text ?? "No material headlines in the last 24 hours."),
  };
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
  const unavailable = new Set(earningsUnavailable(brief));
  const proxies = new Map((brief.sentiment?.tickers ?? []).map((proxy) => [proxy.tickerId, proxy]));
  const valuations = new Map((brief.valuation ?? []).map((row) => [row.tickerId, row]));
  const earnings = new Map((brief.earningsCalendar ?? []).map((event) => [event.tickerId, event]));
  const sections = new Map((brief.tickers ?? []).map((section) => [section.id, section]));

  return TICKERS.map((ticker) => {
    const proxy = proxies.get(ticker.id);
    const valuation = valuations.get(ticker.id);
    const section = sections.get(ticker.id);
    const usable = proxy && !proxy.error;
    const stance = valuation && valueStanceFor(valuation);
    const stanceBasis = !valuation || !hasValuationMetrics(valuation)
      ? undefined
      : stance
        ? `${formatMultiple(valuation.pe!)} vs ${formatMultiple(valuation.pe5yAvg!)} avg`
        : valuation.pe == null ? "No trailing PE" : "No 5y average";
    return {
      tickerId: ticker.id,
      label: ticker.label,
      ...(usable && proxy.price != null ? { price: proxy.price } : {}),
      ...(usable && proxy.drawdownFromHighPct != null ? { drawdownPct: proxy.drawdownFromHighPct } : {}),
      ...(usable && proxy.rsi14 != null ? { rsi: proxy.rsi14 } : {}),
      ...(stance ? { stance } : {}),
      ...(stanceBasis ? { stanceBasis } : {}),
      earnings: nextEarnings(earnings.get(ticker.id), brief.generatedAt),
      earningsNote: !ticker.earningsSymbol ? "—" : unavailable.has(ticker.id) ? "Unavailable" : "Not announced",
      topSignal: topSignal(section?.bullets),
      signalNote: tickerNews(section).emptyMessage,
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

/** The run is daily and Vercel may start it up to an hour late, so allow a margin past 24 hours. */
const STALE_AFTER_HOURS = 27;

/** Warning for a brief that a newer daily run should have replaced, or undefined when it is current. */
export function staleBriefWarning(generatedAt: string, now = new Date()): string | undefined {
  const hours = (now.getTime() - Date.parse(generatedAt)) / 3_600_000;
  if (Number.isNaN(hours)) return "This brief has no valid date, so its data may be out of date.";
  if (hours < STALE_AFTER_HOURS) return undefined;
  const age = hours < 48 ? `${Math.floor(hours)} hours` : `${Math.floor(hours / 24)} days`;
  return `This brief is ${age} old. It was saved on ${formatHumanDate(generatedAt)}, and no newer daily update has arrived. Prices, news and earnings dates may have changed.`;
}

/** When the saved quotes were taken: stocks trade in sessions, Bitcoin around the clock. */
export function priceTimeNote(brief: MarketsBrief): string {
  const quotes = (brief.sentiment?.tickers ?? []).filter((quote) => !quote.error && quote.price != null && quote.asOf);
  const when = (asOf: string) => formatHumanDate(asOf, { withTime: asOf.includes("T") });
  const isCrypto = (tickerId: string) =>
    TICKERS.some((ticker) => ticker.id === tickerId && ticker.quoteSymbol.endsWith("-USD"));
  const stocks = quotes.filter((quote) => !isCrypto(quote.tickerId));
  const latest = stocks.map((quote) => quote.asOf!).sort().at(-1);
  // A halted or delayed quote from an earlier day is named instead of sharing the common date.
  const older = stocks.filter((quote) => quote.asOf!.slice(0, 10) !== latest?.slice(0, 10));
  return [
    latest
      ? `Stock prices and RSI: last trade ${when(latest)}${older.length > 0 ? ` (${older.map((quote) => `${quote.tickerId}: ${when(quote.asOf!)}`).join(", ")})` : ""}`
      : "",
    ...quotes.filter((quote) => isCrypto(quote.tickerId)).map((quote) => `${quote.tickerId}: live price at ${when(quote.asOf!)}`),
  ].filter(Boolean).join(" · ") || `Prices saved ${formatHumanDate(brief.generatedAt)}`;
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
