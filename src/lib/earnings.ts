import { TICKERS } from "@/lib/config";

export type EarningsTiming = "before-open" | "after-close";

export type EarningsDates = {
  tickerId: string;
  previousDate?: string;
  nextDate?: string;
  nextConfirmed?: boolean;
  nextTiming?: EarningsTiming;
};

type EarningsFields = Omit<EarningsDates, "tickerId">;

/** Dates per ticker, plus tickers whose next date could not be checked (they may still have a previous date). */
export type EarningsCalendarResult = {
  events: EarningsDates[];
  failed: string[];
};

type StockAnalysisEarningsRow = {
  date?: string;
  confirmed?: boolean;
  eps_actual?: number | null;
};

const REQUEST_TIMEOUT_MS = 15_000;
const USER_AGENT = "Mozilla/5.0 (compatible; daily-emails-brief/1.0)";

function parseDateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const date = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
    ),
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Nasdaq dates are M/D/YYYY; returns ISO YYYY-MM-DD or null. */
export function parseUsDate(value: string | undefined | null): string | null {
  const match = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(value ?? "");
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function todayUtc(): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

// Nasdaq's API rejects requests that do not look like they come from nasdaq.com.
const NASDAQ_HEADERS = {
  "Accept-Language": "en-US,en;q=0.9",
  Origin: "https://www.nasdaq.com",
  Referer: "https://www.nasdaq.com/",
};

async function fetchJson(url: string, extraHeaders: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...extraHeaders },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

type NasdaqDateResponse = { data?: { reportText?: string | null } | null };
type NasdaqSurpriseResponse = {
  data?: { earningsSurpriseTable?: { rows?: Array<{ dateReported?: string }> | null } | null } | null;
};

/**
 * Parse Nasdaq's earnings-date sentence. "expected* to report" is a company-announced
 * date; "estimated to report … derived from an algorithm" is a projection.
 */
export function parseNasdaqReportText(
  text: string | null | undefined,
  today = todayUtc(),
): Pick<EarningsFields, "nextDate" | "nextConfirmed" | "nextTiming"> {
  const value = text ?? "";
  const iso = parseUsDate(/report earnings on\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(value)?.[1]);
  if (!iso) return {};
  const date = parseDateOnly(iso);
  if (!date || date.getTime() < today.getTime()) return {};
  const timing: EarningsTiming | undefined = /after market close/i.test(value)
    ? "after-close"
    : /(before|prior to) market open/i.test(value)
      ? "before-open"
      : undefined;
  return {
    nextDate: iso,
    nextConfirmed: !/estimated|algorithm/i.test(value),
    ...(timing ? { nextTiming: timing } : {}),
  };
}

/** Latest reported date from Nasdaq's earnings-surprise table. */
export function latestNasdaqReportDate(json: NasdaqSurpriseResponse): string | undefined {
  const rows = json.data?.earningsSurpriseTable?.rows ?? [];
  return rows
    .map((row) => parseUsDate(row.dateReported))
    .filter((iso): iso is string => Boolean(iso))
    .sort()
    .at(-1);
}

/** Nasdaq answered with the last report but not the next date, so "no next date" is unknown, not a fact. */
class NextDateUnavailable extends Error {
  constructor(readonly previousDate: string | undefined, cause: unknown) {
    super("next earnings date could not be checked", { cause });
  }
}

async function fetchNasdaqEarnings(symbol: string): Promise<EarningsFields | null> {
  const encoded = encodeURIComponent(symbol.toUpperCase());
  const [dateResult, surpriseResult] = await Promise.allSettled([
    fetchJson(`https://api.nasdaq.com/api/analyst/${encoded}/earnings-date`, NASDAQ_HEADERS),
    fetchJson(`https://api.nasdaq.com/api/company/${encoded}/earnings-surprise`, NASDAQ_HEADERS),
  ]);
  const previousDate = surpriseResult.status === "fulfilled"
    ? latestNasdaqReportDate(surpriseResult.value as NasdaqSurpriseResponse)
    : undefined;
  if (dateResult.status === "rejected") throw new NextDateUnavailable(previousDate, dateResult.reason);
  const next = parseNasdaqReportText((dateResult.value as NasdaqDateResponse)?.data?.reportText);
  if (!next.nextDate && !previousDate) return null;
  return { ...(previousDate ? { previousDate } : {}), ...next };
}

function isReported(row: StockAnalysisEarningsRow, date: Date, today: Date) {
  if (row.eps_actual != null) return true;
  return date.getTime() < today.getTime();
}

async function fetchStockAnalysisEarnings(symbol: string): Promise<EarningsFields | null> {
  const json = (await fetchJson(
    `https://stockanalysis.com/api/symbol/s/${encodeURIComponent(symbol.toLowerCase())}/earnings`,
  )) as { data?: StockAnalysisEarningsRow[] };
  const rows = Array.isArray(json.data) ? json.data : [];
  if (rows.length === 0) return null;

  const today = todayUtc();
  const dated = rows
    .map((row) => {
      if (!row.date) return null;
      const date = parseDateOnly(row.date);
      if (!date) return null;
      return { row, date, iso: row.date.slice(0, 10) };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  const previous = dated
    .filter((entry) => isReported(entry.row, entry.date, today))
    .sort((a, b) => b.date.getTime() - a.date.getTime())[0];
  const next = dated
    .filter((entry) => !isReported(entry.row, entry.date, today))
    .sort((a, b) => a.date.getTime() - b.date.getTime())[0];

  if (!previous && !next) return null;
  return {
    previousDate: previous?.iso,
    nextDate: next?.iso,
    nextConfirmed: next ? Boolean(next.row.confirmed) : undefined,
  };
}

/**
 * Nasdaq first (next date, timing, confirmation, last report), Stock Analysis as fallback.
 * `failed` means Nasdaq's next date errored and no fallback produced one: Stock Analysis
 * often answers with an empty list, which must not turn a Nasdaq outage into "no date".
 */
async function fetchSymbolEarnings(symbol: string): Promise<{ dates: EarningsFields | null; failed: boolean }> {
  let primaryFailed = false;
  let previousDate: string | undefined;
  for (const [index, source] of [fetchNasdaqEarnings, fetchStockAnalysisEarnings].entries()) {
    try {
      const dates = await source(symbol);
      if (dates) {
        const merged = { ...dates, previousDate: dates.previousDate ?? previousDate };
        return { dates: merged, failed: primaryFailed && !dates.nextDate };
      }
    } catch (error) {
      if (index === 0) primaryFailed = true;
      if (error instanceof NextDateUnavailable) previousDate = error.previousDate;
      console.warn(`earnings: ${source.name} failed for ${symbol}`, error);
    }
  }
  return { dates: previousDate ? { previousDate } : null, failed: primaryFailed };
}

/** Previous + next report dates for tickers with an earningsSymbol. */
export async function collectEarningsCalendar(): Promise<EarningsCalendarResult> {
  const events: EarningsDates[] = [];
  const failed: string[] = [];
  await Promise.all(
    TICKERS.map(async (ticker) => {
      if (!ticker.earningsSymbol) return;
      const { dates, failed: unchecked } = await fetchSymbolEarnings(ticker.earningsSymbol);
      if (unchecked) failed.push(ticker.id);
      if (dates) events.push({ tickerId: ticker.id, ...dates });
    }),
  );

  const order = new Map<string, number>(
    TICKERS.map((ticker, index) => [ticker.id, index]),
  );
  const byOrder = (a: string, b: string) => (order.get(a) ?? 0) - (order.get(b) ?? 0);
  events.sort((a, b) => byOrder(a.tickerId, b.tickerId));
  failed.sort(byOrder);
  return { events, failed };
}
