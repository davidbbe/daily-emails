import type { Metadata } from "next";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { SvgMarkup } from "@/components/SvgMarkup";
import { TradingViewChart } from "@/components/TradingViewChart";
import type { BriefBullet, EarningsEvent } from "@/lib/brief";
import { SECTORS, TICKERS, type SectorConfig } from "@/lib/config";
import { formatHumanDate, formatRelativeDay } from "@/lib/dates";
import {
  buildFearGreedGaugeSvg,
  gaugeScoreFromMeter,
} from "@/lib/fear-greed-gauge";
import { isValidMarketsToken } from "@/lib/markets-auth";
import { loadMarketsBrief } from "@/lib/markets-brief";
import {
  buildWatchlistRows,
  earningsUnavailable,
  EARNINGS_SOON_DAYS,
  formatEarningsWhen,
  formatPrice,
  priceTimeNote,
  staleBriefWarning,
  tickerNews,
  upcomingEarnings,
  type WatchlistRow,
} from "@/lib/markets-view";
import { meterBand, sentimentSummary, type FearGreedMeter, type SentimentBand } from "@/lib/sentiment";
import { buildVixLineChartSvg } from "@/lib/vix-line-chart";
import {
  formatInsiderUsd,
  hasInsiderTrades,
  type InsiderBrief,
  type InsiderCluster,
} from "@/lib/openinsider";
import type { WhaleBrief } from "@/lib/whale-brief";
import type { WhaleManagerMove } from "@/lib/whales";
import {
  hasValuationMetrics,
  valuationContextLine,
  valuationMetrics,
  valueStanceFor,
  type TickerValuation,
  type ValueStance,
} from "@/lib/valuation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Markets brief · Daily Emails",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const BAND_STYLES: Record<SentimentBand, string> = {
  "Extreme Fear": "border border-rose-400/20 bg-rose-400/10 text-rose-300",
  Fear: "border border-rose-400/20 bg-rose-400/10 text-rose-300",
  Neutral: "border border-white/10 bg-white/5 text-[#a5b2ac]",
  Greed: "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  "Extreme Greed":
    "border border-lime-400/20 bg-lime-400/10 text-lime-300",
};

const FLAG_STYLES: Record<BriefBullet["flag"], string> = {
  Actionable: "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  Watch: "border border-amber-400/20 bg-amber-400/10 text-amber-300",
  Noise: "border border-white/10 bg-white/5 text-[#89968f]",
};

const VALUE_STANCE_STYLES: Record<ValueStance, string> = {
  Cheap: "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  Fair: "border border-white/10 bg-white/5 text-[#a5b2ac]",
  Rich: "border border-amber-400/20 bg-amber-400/10 text-amber-300",
  Trap: "border border-rose-400/20 bg-rose-400/10 text-rose-300",
};

const TICKER_PILL: Record<string, string> = {
  TSLA: "border border-rose-400/20 bg-rose-400/10 text-rose-300",
  MU: "border border-sky-400/20 bg-sky-400/10 text-sky-300",
  META: "border border-violet-400/20 bg-violet-400/10 text-violet-300",
  BTC: "border border-orange-400/20 bg-orange-400/10 text-orange-300",
  AVGO: "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  CRCL: "border border-cyan-400/20 bg-cyan-400/10 text-cyan-300",
  SPCX: "border border-white/10 bg-white/5 text-[#a5b2ac]",
  MSFT: "border border-blue-400/20 bg-blue-400/10 text-blue-300",
  WQTM: "border border-indigo-400/20 bg-indigo-400/10 text-indigo-300",
  SMH: "border border-sky-400/20 bg-sky-400/10 text-sky-300",
  IGV: "border border-blue-400/20 bg-blue-400/10 text-blue-300",
  XLE: "border border-amber-400/20 bg-amber-400/10 text-amber-300",
  XLF: "border border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
  XLU: "border border-teal-400/20 bg-teal-400/10 text-teal-300",
  XLY: "border border-rose-400/20 bg-rose-400/10 text-rose-300",
  XLP: "border border-lime-400/20 bg-lime-400/10 text-lime-300",
  IWM: "border border-white/10 bg-white/5 text-[#a5b2ac]",
};

function formatSigned(n: number | undefined, digits = 1) {
  if (n === undefined || !Number.isFinite(n)) return "";
  const fixed = n.toFixed(digits);
  return n > 0 ? `+${fixed}` : fixed;
}

function formatMeterDeltas(meter: FearGreedMeter) {
  const dayDigits = meter.id === "vix" ? 2 : 1;
  return [
    meter.changeDay !== undefined
      ? `${formatSigned(meter.changeDay, dayDigits)} vs ${meter.id === "crypto" ? "previous day" : "previous close"}`
      : "",
    meter.changeWeek !== undefined
      ? `${formatSigned(meter.changeWeek, 1)} vs a week earlier`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function formatEarningsDate(value: string) {
  return formatHumanDate(value, { withTime: false });
}

function BandBadge({ band }: { band?: SentimentBand | null }) {
  if (!band) return null;
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.12em] ${BAND_STYLES[band]}`}
    >
      {band}
    </span>
  );
}

function SectionHeading({
  index,
  title,
  aside,
}: {
  index: number;
  title: string;
  aside?: ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <span className="font-mono text-[10px] text-lime-300">
        {String(index).padStart(2, "0")}
      </span>
      <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[#9aa9a1]">
        {title}
      </h2>
      <span className="h-px flex-1 bg-white/8" />
      {aside}
    </div>
  );
}

/** Collapsible block; TradingView charts inside only load once it is opened. */
function Disclosure({
  label,
  children,
  className = "",
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={`group/disclosure ${className}`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-[#9aa9a1] transition-colors hover:text-lime-300 [&::-webkit-details-marker]:hidden">
        <span className="inline-block w-3 text-lime-300 transition-transform group-open/disclosure:rotate-90">
          ›
        </span>
        {label}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

const STANCE_TEXT: Record<ValueStance, string> = {
  Cheap: "text-emerald-300",
  Fair: "text-[#a5b2ac]",
  Rich: "text-amber-300",
  Trap: "text-rose-300",
};

function rsiClass(rsi: number) {
  if (rsi >= 70) return "text-amber-300";
  if (rsi <= 30) return "text-emerald-300";
  return "text-[#dce4df]";
}

function WatchlistSummary({
  rows,
  priceNote,
  missingEarnings,
}: {
  rows: WatchlistRow[];
  priceNote: string;
  missingEarnings: string[];
}) {
  const soon = upcomingEarnings(rows);
  return (
    <div className="overflow-hidden rounded-3xl border border-white/8 bg-[#0d1311]">
      {soon.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-white/8 bg-amber-400/5 px-5 py-3 text-sm">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-amber-300">
            Earnings next {EARNINGS_SOON_DAYS} days
          </span>
          {soon.map((row) => (
            <span key={row.tickerId} className="text-[#dce4df]">
              <span className="font-semibold">{row.tickerId}</span>{" "}
              {formatEarningsDate(row.earnings!.date)}{" "}
              <span className="text-[#89968f]">
                ({formatEarningsWhen(row.earnings!)})
              </span>
            </span>
          ))}
        </div>
      ) : null}
      <ul className="divide-y divide-white/5 sm:hidden">
        {rows.map((row) => (
          <li key={row.tickerId} className="px-4 py-3">
            <div className="flex items-baseline justify-between gap-3">
              <a
                href={`#ticker-${row.tickerId}`}
                className="font-semibold text-[#f4f7f5] no-underline"
              >
                {row.tickerId}
              </a>
              <span className="font-mono text-xs tabular-nums text-[#9aa9a1]">
                {row.price != null ? formatPrice(row.price) : "—"}
                {row.drawdownPct != null ? (
                  <span className={row.drawdownPct <= -20 ? " text-rose-300" : ""}>
                    {` · ${row.drawdownPct.toFixed(1)}%`}
                  </span>
                ) : null}
                {row.rsi != null ? ` · RSI ${Math.round(row.rsi)}` : ""}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-[#89968f]">
              {row.stance ? (
                <span>
                  <span className={`font-semibold ${STANCE_TEXT[row.stance]}`}>{row.stance}</span>{" "}
                  ({row.stanceBasis})
                </span>
              ) : null}
              {row.earnings ? (
                <span
                  className={
                    row.earnings.daysAway <= EARNINGS_SOON_DAYS ? "text-amber-300" : ""
                  }
                >
                  Earnings {formatEarningsDate(row.earnings.date)} ({formatEarningsWhen(row.earnings)})
                </span>
              ) : row.earningsNote !== "—" ? (
                <span>Next earnings: {row.earningsNote.toLowerCase()}</span>
              ) : null}
            </div>
            {row.topSignal ? (
              <p className="mt-1.5 text-[13px] leading-snug text-[#bdc9c2]">
                <span
                  className={`mr-1.5 inline-block rounded-full px-1.5 py-px text-[9px] font-bold uppercase tracking-wide ${FLAG_STYLES[row.topSignal.flag]}`}
                >
                  {row.topSignal.flag}
                </span>
                {row.topSignal.text}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[46rem] text-left text-sm">
          <thead>
            <tr className="border-b border-white/8 font-mono text-[9px] uppercase tracking-[0.12em] text-[#65736d]">
              <th className="px-5 py-2.5 font-semibold">Ticker</th>
              <th className="px-3 py-2.5 text-right font-semibold">Price</th>
              <th className="px-3 py-2.5 text-right font-semibold">vs 52w high</th>
              <th className="px-3 py-2.5 text-right font-semibold">RSI</th>
              <th className="px-3 py-2.5 font-semibold">Value</th>
              <th className="px-3 py-2.5 font-semibold">Next earnings</th>
              <th className="px-5 py-2.5 font-semibold">Top signal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.tickerId}
                className="border-b border-white/5 align-top last:border-0 hover:bg-white/2"
              >
                <td className="px-5 py-3">
                  <a
                    href={`#ticker-${row.tickerId}`}
                    className="font-semibold text-[#f4f7f5] no-underline hover:text-lime-300"
                  >
                    {row.tickerId}
                  </a>
                </td>
                <td className="px-3 py-3 text-right font-mono tabular-nums text-[#dce4df]">
                  {row.price != null ? formatPrice(row.price) : "—"}
                </td>
                <td
                  className={`px-3 py-3 text-right font-mono tabular-nums ${
                    row.drawdownPct != null && row.drawdownPct <= -20
                      ? "text-rose-300"
                      : "text-[#dce4df]"
                  }`}
                >
                  {row.drawdownPct != null ? `${row.drawdownPct.toFixed(1)}%` : "—"}
                </td>
                <td
                  className={`px-3 py-3 text-right font-mono tabular-nums ${
                    row.rsi != null ? rsiClass(row.rsi) : "text-[#65736d]"
                  }`}
                >
                  {row.rsi != null ? Math.round(row.rsi) : "—"}
                </td>
                <td className="px-3 py-3">
                  {row.stance ? (
                    <div className={`font-semibold ${STANCE_TEXT[row.stance]}`}>
                      {row.stance}
                    </div>
                  ) : null}
                  <div className="whitespace-nowrap text-xs text-[#65736d]">
                    {row.stanceBasis ?? "—"}
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-3">
                  {row.earnings ? (
                    <>
                      <div
                        className={
                          row.earnings.daysAway <= EARNINGS_SOON_DAYS
                            ? "font-semibold text-amber-300"
                            : "text-[#dce4df]"
                        }
                      >
                        {formatEarningsDate(row.earnings.date)}
                      </div>
                      <div className="text-xs text-[#65736d]">
                        {formatEarningsWhen(row.earnings)}
                      </div>
                    </>
                  ) : (
                    <span className="text-[#65736d]">
                      {row.earningsNote}
                    </span>
                  )}
                </td>
                <td className="max-w-md px-5 py-3 text-[13px] leading-snug text-[#bdc9c2]">
                  {row.topSignal ? (
                    <>
                      <span
                        className={`mr-1.5 inline-block rounded-full px-1.5 py-px text-[9px] font-bold uppercase tracking-wide ${FLAG_STYLES[row.topSignal.flag]}`}
                      >
                        {row.topSignal.flag}
                      </span>
                      {row.topSignal.text}
                    </>
                  ) : (
                    <span className="text-[#65736d]">{row.signalNote}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-white/8 px-5 py-2.5 font-mono text-[10px] text-[#65736d]">
        {priceNote}
        {missingEarnings.length > 0
          ? ` · Earnings dates could not be checked for ${missingEarnings.join(", ")}`
          : ""}
        <br />
        Value compares PE with the company&apos;s own 5-year average: Cheap is
        20%+ below, Rich is 20%+ above, and Trap is cheap with weak returns,
        negative cash flow or heavy debt.
      </p>
    </div>
  );
}

function MeterCard({ meter }: { meter: FearGreedMeter }) {
  const shortLabel =
    meter.id === "cnn" ? "Stocks" : meter.id === "crypto" ? "Crypto" : "VIX";
  const deltas = formatMeterDeltas(meter);
  const isVix = meter.id === "vix";
  const vixHistory = isVix
    ? (meter.history ?? []).filter(
        (n) => typeof n === "number" && Number.isFinite(n),
      )
    : [];
  const score = isVix ? null : gaugeScoreFromMeter(meter);
  const rawValueLabel =
    meter.value == null
      ? "—"
      : isVix
        ? meter.value.toFixed(2)
        : String(Math.round(meter.value));

  return (
    <article className="group rounded-3xl border border-white/8 bg-[#0d1311] p-5 transition-colors hover:border-white/14">
      <a
        href={meter.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-[#718079] no-underline transition-colors hover:text-lime-300"
      >
        {shortLabel}
      </a>
      {isVix && vixHistory.length >= 2 ? (
        <SvgMarkup
          className="mx-auto mt-2 w-full [&_svg]:h-auto [&_svg]:w-full"
          svg={buildVixLineChartSvg({
            history: vixHistory,
            asOf: meter.asOf,
          })}
        />
      ) : score != null ? (
        <SvgMarkup
          className="mx-auto mt-2 w-full [&_svg]:h-auto [&_svg]:w-full"
          svg={buildFearGreedGaugeSvg({ score, activeColorOnly: true })}
        />
      ) : (
        <div className="py-10 text-center text-2xl font-semibold text-[#f4f7f5]">
          {rawValueLabel}
          {meter.error ? (
            <p className="mt-2 text-sm font-normal italic text-[#65736d]">
              {meter.error}
            </p>
          ) : null}
        </div>
      )}
      <div className="mt-2 flex flex-col items-center gap-1">
        {isVix && meter.value != null ? (
          <p className="text-center font-mono text-2xl font-semibold tabular-nums text-[#f4f7f5]">
            {meter.value.toFixed(2)}
          </p>
        ) : null}
        <BandBadge band={meterBand(meter)} />
        {isVix ? (
          <p className="text-center font-mono text-[10px] text-[#65736d]">
            Last ~3 months · daily closes
          </p>
        ) : null}
        {deltas ? (
          <p className="text-center font-mono text-[10px] text-[#65736d]">{deltas}</p>
        ) : null}
      </div>
    </article>
  );
}

function TickerValueCard({ valuation }: { valuation: TickerValuation }) {
  if (!hasValuationMetrics(valuation)) return null;
  const metrics = valuationMetrics(valuation);
  const context = valuationContextLine(valuation);
  const note = valuation.valueInvestorNote?.trim();
  const stance = valueStanceFor(valuation);

  return (
    <div className="border-b border-white/8 px-5 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        {stance ? (
          <span
            className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${VALUE_STANCE_STYLES[stance]}`}
          >
            {stance}
          </span>
        ) : null}
        <p className="min-w-0 flex-1 text-sm leading-relaxed text-[#bdc9c2]">
          {context ? (
            <span className="font-mono text-xs text-[#dce4df]">{context}</span>
          ) : null}
          {context && note ? " — " : null}
          {note}
        </p>
      </div>
      <Disclosure label="All multiples" className="mt-2">
        <div className="grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-6">
          {metrics.map((metric) => (
            <div key={metric.key}>
              <div className="text-[10px] font-bold uppercase tracking-wide text-[#65736d]">
                {metric.label}
              </div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-[#f4f7f5]">
                {metric.value}
              </div>
            </div>
          ))}
        </div>
      </Disclosure>
    </div>
  );
}

function TickerEarningsDates({ event, note }: { event?: EarningsEvent; note: string }) {
  return (
    <div className="flex shrink-0 items-start gap-4 text-right sm:gap-5">
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
          Prev earnings
        </div>
        <div className="mt-0.5 text-xs font-semibold tabular-nums text-slate-600 sm:text-sm">
          {event?.previousDate ? formatEarningsDate(event.previousDate) : "Unavailable"}
        </div>
      </div>
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
          Next earnings
        </div>
        <div className="mt-0.5 text-xs font-semibold tabular-nums text-slate-900 sm:text-sm">
          {event?.nextDate
            ? `${formatEarningsDate(event.nextDate)}${event.nextConfirmed === false ? " (est.)" : ""}`
            : note}
        </div>
        {event?.nextDate && event.nextTiming ? (
          <div className="text-[10px] text-slate-400">
            {event.nextTiming === "after-close" ? "After close" : "Before open"}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function signedInsiderUsd(amount: number, side: "buy" | "sell") {
  const formatted = formatInsiderUsd(amount);
  return side === "buy" ? `+${formatted}` : `−${formatted}`;
}

function clusterRoleLabel(row: InsiderCluster) {
  if (row.titleSummary) return row.titleSummary;
  return row.titles.slice(0, 2).join(", ");
}

function formatMarketCap(value?: number) {
  if (value == null || !Number.isFinite(value)) return "";
  if (value >= 1_000_000_000_000) {
    return `$${(value / 1_000_000_000_000).toFixed(1)}T market cap`;
  }
  return `$${Math.round(value / 1_000_000_000)}B market cap`;
}

function companyTierLabel(row: InsiderCluster) {
  return row.companyTier === "sp500" ? "S&P 500" : "Large cap";
}

function CompanyContext({ row }: { row: InsiderCluster }) {
  const metadata = [
    formatMarketCap(row.marketCap),
    row.sector,
    row.industry,
  ].filter(Boolean);

  return (
    <>
      {metadata.length > 0 ? (
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[#718079]">
          {metadata.join(" · ")}
        </p>
      ) : null}
      {row.companySummary ? (
        <p className="mt-3 text-sm leading-6 text-[#9aa9a1]">
          {row.companySummary}
        </p>
      ) : null}
    </>
  );
}

function BuyTickerCard({ row }: { row: InsiderCluster }) {
  const pill = TICKER_PILL[row.ticker] ?? "bg-slate-100 text-slate-600";
  const recency = row.latestTradeDate
    ? formatRelativeDay(row.latestTradeDate)
    : "—";
  const roleLabel = clusterRoleLabel(row);
  const people = row.trades ?? [];

  return (
    <article className="overflow-hidden rounded-3xl border border-white/8 bg-[#0d1311] transition-colors hover:border-white/14">
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-1 font-mono text-xs font-bold ${pill}`}
              >
                {row.ticker}
              </span>
              <span className="rounded-full border border-lime-300/15 bg-lime-300/8 px-2.5 py-1 font-mono text-[9px] font-semibold uppercase tracking-widest text-lime-300">
                {companyTierLabel(row)}
              </span>
              {row.watchlist ? (
                <span className="rounded-full border border-white/8 bg-white/4 px-2.5 py-1 font-mono text-[9px] uppercase tracking-widest text-[#9aa9a1]">
                  Watchlist
                </span>
              ) : null}
            </div>
            <h3 className="mt-3 text-lg font-semibold tracking-[-0.02em] text-[#f4f7f5]">
              {row.company}
            </h3>
          </div>
          <div className="shrink-0 text-right">
            <p className="font-mono text-[9px] uppercase tracking-widest text-[#65736d]">
              Insider buying
            </p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-300">
              {signedInsiderUsd(row.valueUsd, "buy")}
            </p>
          </div>
        </div>
        <CompanyContext row={row} />

        <dl className="mt-5 grid grid-cols-3 divide-x divide-white/8 rounded-2xl border border-white/8 bg-white/2.5 py-3">
          <div className="px-3">
            <dt className="font-mono text-[9px] uppercase tracking-[0.08em] text-[#65736d]">
              Buyers
            </dt>
            <dd className="mt-1 text-sm font-semibold text-[#dce4df]">
              {row.insiderCount}
            </dd>
          </div>
          <div className="px-3">
            <dt className="font-mono text-[9px] uppercase tracking-[0.08em] text-[#65736d]">
              Roles
            </dt>
            <dd className="mt-1 truncate text-sm font-semibold text-[#dce4df]">
              {roleLabel || "Insider"}
            </dd>
          </div>
          <div className="px-3">
            <dt className="font-mono text-[9px] uppercase tracking-[0.08em] text-[#65736d]">
              Last buy
            </dt>
            <dd className="mt-1 text-sm font-semibold text-[#dce4df]">
              {recency}
            </dd>
          </div>
        </dl>
      </div>

      {people.length > 0 ? (
        <details className="group border-t border-white/8">
          <summary className="flex cursor-pointer items-center justify-between px-5 py-3 text-xs font-medium text-[#9aa9a1] transition-colors hover:bg-white/3 hover:text-lime-300">
            <span>
              View {people.length} reported trade
              {people.length === 1 ? "" : "s"}
            </span>
            <span className="transition-transform group-open:rotate-45">+</span>
          </summary>
          <ul className="space-y-2 border-t border-white/8 px-5 py-4">
            {people.map((person, index) => (
              <li
                key={`${row.ticker}-${person.insider}-${person.tradeDate}-${index}`}
                className="flex items-baseline justify-between gap-3 text-xs text-slate-600"
              >
                <span className="min-w-0 truncate">
                  {person.insider}
                  {person.title ? (
                    <span className="text-slate-400"> · {person.title}</span>
                  ) : null}
                </span>
                <span className="shrink-0 tabular-nums text-slate-500">
                  {signedInsiderUsd(person.valueUsd, "buy")}
                  {person.tradeDate
                    ? ` · ${formatRelativeDay(person.tradeDate)}`
                    : ""}
                </span>
              </li>
            ))}
            <li className="flex gap-4 pt-1">
              <a
                href={row.tickerUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-medium text-teal-800 no-underline hover:underline"
              >
                Open filing data
              </a>
              {row.companyProfileUrl ? (
                <a
                  href={row.companyProfileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-medium text-teal-800 no-underline hover:underline"
                >
                  Company profile
                </a>
              ) : null}
            </li>
          </ul>
        </details>
      ) : null}
    </article>
  );
}

function SellTickerCard({ row }: { row: InsiderCluster }) {
  const pill = TICKER_PILL[row.ticker] ?? "bg-slate-100 text-slate-600";
  return (
    <article className="rounded-2xl border border-white/8 bg-white/2.5 p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${pill}`}
            >
              {row.ticker}
            </span>
            <span className="font-mono text-[9px] uppercase tracking-[0.08em] text-[#718079]">
              {companyTierLabel(row)}
            </span>
          </div>
          <h3 className="mt-2 truncate text-sm font-semibold text-[#dce4df]">
            {row.company}
          </h3>
          <p className="mt-1 text-xs text-[#65736d]">
            {[formatMarketCap(row.marketCap), row.sector]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-mono text-sm font-semibold tabular-nums text-rose-300">
            {signedInsiderUsd(row.valueUsd, "sell")}
          </p>
          <p className="mt-1 text-xs tabular-nums text-[#65736d]">
            {row.latestTradeDate ? formatRelativeDay(row.latestTradeDate) : "—"}
          </p>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-xs text-[#7f8e87]">
        {row.watchlist ? (
          <span>Watchlist ·</span>
        ) : null}
        <span>{row.insiderCount} seller{row.insiderCount === 1 ? "" : "s"}</span>
      </div>
    </article>
  );
}

function InsiderTradesSection({ insiders, index }: { insiders?: InsiderBrief; index: number }) {
  if (!insiders || !hasInsiderTrades(insiders)) {
    if (insiders?.error) {
      return (
        <section className="mb-12">
          <SectionHeading index={index} title="Insider buying" />
          <p className="italic text-slate-400">Insider filings could not be checked today.</p>
        </section>
      );
    }
    return null;
  }

  const rankedBuys = (insiders.clusters ?? []).filter(
    (row) => row.companyTier != null,
  );
  const notableSells = (insiders.sellGroups ?? []).filter(
    (row) => row.companyTier != null,
  );
  if (rankedBuys.length === 0 && notableSells.length === 0) return null;
  const visibleTickerCount = new Set(
    [...rankedBuys, ...notableSells].map((row) => row.ticker),
  ).size;
  const sp500Count = new Set(
    [...rankedBuys, ...notableSells]
      .filter((row) => row.companyTier === "sp500")
      .map((row) => row.ticker),
  ).size;

  return (
    <section className="mb-12">
      <SectionHeading
        index={index}
        title="Insider buying"
        aside={
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#65736d]">
            {insiders.windowLabel}
          </span>
        }
      />
      <p className="mb-4 max-w-3xl text-sm leading-6 text-[#9aa9a1]">
        Open-market purchases by executives and directors at{" "}
        {insiders.universeLabel || "S&P 500 and large-cap"} companies, ranked
        by number of buyers, then dollar value.
        {(insiders.screenedOutTickerCount ?? 0) > 0
          ? ` ${insiders.screenedOutTickerCount} smaller companies hidden.`
          : ""}{" "}
        <span className="text-xs text-[#65736d]">
          Source:{" "}
          <a
            href={insiders.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#9aa9a1] underline decoration-white/20 underline-offset-2 hover:text-lime-300"
          >
            {insiders.sourceName}
          </a>
          {visibleTickerCount > 0 ? ` · ${visibleTickerCount} names, ${sp500Count} in the S&P 500` : ""}
        </span>
      </p>

      {rankedBuys.length > 0 ? (
        <div>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#dce4df]">
                Top purchases
              </h3>
              <p className="mt-1 text-xs text-[#65736d]">
                Open-market buys · trade dates shown
              </p>
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {rankedBuys.map((row) => (
              <BuyTickerCard key={row.ticker} row={row} />
            ))}
          </div>
        </div>
      ) : null}

      {notableSells.length > 0 ? (
        <div className={rankedBuys.length > 0 ? "mt-7" : ""}>
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-[#dce4df]">
              Notable sales
            </h3>
            <p className="mt-1 text-xs text-[#65736d]">
              Context only—insiders sell for many personal reasons.
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            {notableSells.map((row) => (
              <SellTickerCard key={`sell-${row.ticker}`} row={row} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function dataromaStockUrl(ticker: string) {
  return `https://www.dataroma.com/m/stock.php?sym=${encodeURIComponent(ticker)}`;
}

function formatMoveAction(move: WhaleManagerMove) {
  if (move.action === "Buy") return "New buy";
  if (move.shareChangePct != null) return `Add ${move.shareChangePct}%`;
  return "Add";
}

const NOTABLE_ADDS_LIMIT = 7;

function BulletItem({ bullet }: { bullet: BriefBullet }) {
  return (
    <li className="text-[15px] leading-relaxed text-slate-800">
      <span
        className={`mr-2 inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${FLAG_STYLES[bullet.flag]}`}
      >
        {bullet.flag}
      </span>
      {bullet.text}
      {bullet.sourceUrl ? (
        <>
          {" "}
          <a
            href={bullet.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-medium text-teal-800 underline decoration-teal-800/30 underline-offset-2 hover:decoration-teal-800"
          >
            {bullet.sourceName || "Source"}
          </a>
        </>
      ) : null}
    </li>
  );
}

function SectorCard({ sector }: { sector: SectorConfig }) {
  const pill = TICKER_PILL[sector.id] ?? "border border-white/10 bg-white/5 text-[#a5b2ac]";

  return (
    <article className="min-w-0 overflow-hidden rounded-3xl border border-white/8 bg-[#0d1311] transition-colors hover:border-white/14">
      <div className="flex min-w-0 items-baseline gap-2 border-b border-slate-100 px-5 py-4">
        <span
          className={`inline-block shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${pill}`}
        >
          {sector.id}
        </span>
        <span className="shrink-0 text-lg font-semibold tracking-[-0.02em] text-[#f4f7f5]">
          {sector.label}
        </span>
        <span className="min-w-0 truncate text-sm text-[#65736d]">{sector.name}</span>
      </div>
      <div className="space-y-2.5 border-b border-white/8 px-5 py-3">
        <p className="text-sm leading-relaxed text-[#9aa9a1]">{sector.blurb}</p>
        <ul className="flex flex-wrap gap-1.5">
          {sector.names.map((name) => (
            <li
              key={name}
              className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-medium text-[#c5d0cb]"
            >
              {name}
            </li>
          ))}
        </ul>
      </div>
      <Disclosure label="Chart" className="min-w-0 px-5 py-3">
        <TradingViewChart compact symbol={sector.tradingViewSymbol} height={300} />
      </Disclosure>
    </article>
  );
}

function SectorsSection({ index }: { index: number }) {
  return (
    <section className="mb-12">
      <SectionHeading index={index} title="Sector ETFs" />
      <p className="mb-4 text-sm text-[#9aa9a1]">
        Reference ETFs for spotting sector leadership. Open a chart to compare
        price and RSI.
      </p>
      <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {SECTORS.map((sector) => (
          <SectorCard key={sector.id} sector={sector} />
        ))}
      </div>
    </section>
  );
}

function WhaleWatchSection({ whales, index }: { whales?: WhaleBrief; index: number }) {
  if (!whales) return null;
  const notableBuys = whales.notableBuys.slice(0, NOTABLE_ADDS_LIMIT);
  const hasBody =
    Boolean(whales.briefing?.trim()) ||
    whales.clusteredBuys.length > 0 ||
    notableBuys.length > 0;
  if (!hasBody) {
    if (!whales.error) return null;
    return (
      <section className="mb-12">
        <SectionHeading index={index} title="Superinvestor 13Fs" />
        <p className="italic text-slate-400">13F holdings could not be loaded today.</p>
      </section>
    );
  }

  const filingNote =
    whales.filingsSoFar != null && whales.filingsTotal != null
      ? `${whales.filingsSoFar} of ${whales.filingsTotal} filed`
      : null;
  const topClustered = whales.clusteredBuys
    .slice(0, 4)
    .map((row) => `${row.ticker} (${row.buyerCount} funds)`)
    .join(", ");

  return (
    <section className="mb-12">
      <SectionHeading
        index={index}
        title="Superinvestor 13Fs"
        aside={
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#65736d]">
            {[whales.quarterLabel, filingNote].filter(Boolean).join(" · ")}
          </span>
        }
      />
      <p className="mb-3 text-sm leading-6 text-[#9aa9a1]">
        Quarterly holdings, filed up to 45 days after quarter end — slow-moving
        context, not today&apos;s trades.
        {topClustered ? (
          <>
            {" "}Most-bought:{" "}
            <span className="font-semibold text-[#dce4df]">{topClustered}</span>.
          </>
        ) : null}
      </p>
      <Disclosure label="Show 13F briefing, clustered buys, and notable adds">
      <div className="market-surface overflow-hidden rounded-3xl border border-white/8 bg-[#0d1311]">
        {whales.briefing?.trim() ? (
          <div className="border-b border-slate-100 px-5 py-5">
            <p className="text-[15px] leading-relaxed text-slate-800">
              {whales.briefing}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              {whales.buyAddCount
                ? `${whales.buyAddCount} buys/adds reported so far this quarter. `
                : ""}
              Data from{" "}
              <a
                href={whales.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-white/20 underline-offset-2 hover:text-lime-300"
              >
                {whales.sourceName}
              </a>
              .
            </p>
          </div>
        ) : null}

        {whales.themes.length > 0 ? (
          <div className="grid gap-px border-b border-slate-100 bg-slate-100 sm:grid-cols-2 lg:grid-cols-3">
            {whales.themes.map((theme, index) => (
              <div
                key={`${theme.title}-${index}`}
                className="bg-white px-5 py-4"
              >
                <div className="text-[11px] font-bold uppercase tracking-wide text-teal-800">
                  {theme.title}
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
                  {theme.detail}
                </p>
              </div>
            ))}
          </div>
        ) : null}

        <div
          className={`grid gap-px bg-slate-100 ${
            whales.clusteredBuys.length > 0 && notableBuys.length > 0
              ? "lg:grid-cols-2"
              : ""
          }`}
        >
          {whales.clusteredBuys.length > 0 ? (
            <div className="bg-white px-5 py-4">
              <div className="mb-3 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                Clustered buys
              </div>
              <ul className="space-y-2">
                {whales.clusteredBuys.map((row) => (
                  <li
                    key={row.ticker}
                    className="flex items-baseline justify-between gap-3 text-sm"
                  >
                    <a
                      href={dataromaStockUrl(row.ticker)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-w-0 truncate text-slate-800 no-underline hover:text-teal-800"
                    >
                      <span className="font-semibold">{row.ticker}</span>
                      <span className="ml-2 text-slate-500">{row.name}</span>
                    </a>
                    <span className="shrink-0 tabular-nums text-slate-500">
                      {row.buyerCount} funds
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {notableBuys.length > 0 ? (
            <div className="bg-white px-5 py-4">
              <div className="mb-3 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                Notable adds
              </div>
              <ul className="space-y-2.5">
                {notableBuys.map((move) => (
                  <li
                    key={`${move.manager}-${move.ticker}-${move.period}`}
                    className="text-sm leading-snug text-slate-700"
                  >
                    <span className="font-semibold text-slate-900">
                      {move.manager}
                    </span>
                    <span className="text-slate-400"> · {move.period}</span>
                    <div className="mt-0.5 text-slate-600">
                      {formatMoveAction(move)}{" "}
                      <a
                        href={dataromaStockUrl(move.ticker)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-teal-800 no-underline hover:underline"
                      >
                        {move.ticker}
                      </a>{" "}
                      · {move.portfolioPct.toFixed(1)}% of book
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

      </div>
      </Disclosure>
    </section>
  );
}

export default async function MarketsPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  if (!isValidMarketsToken(token)) notFound();

  const brief = await loadMarketsBrief();
  if (!brief) {
    return (
      <main className="markets-page min-h-screen px-4 py-16 text-[#f4f7f5]">
        <div className="market-surface mx-auto max-w-2xl rounded-3xl border border-white/8 bg-[#0d1311] p-8">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-lime-300">
            Daily Emails
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-[-0.04em]">
            Markets brief
          </h1>
          <p className="mt-4 text-base leading-relaxed text-[#9aa9a1]">
            No markets brief has been saved yet. Run the daily brief once, then
            refresh this page.
          </p>
        </div>
      </main>
    );
  }

  const meters = brief.sentiment?.meters ?? [];
  const earningsByTicker = new Map(
    brief.earningsCalendar.map((event) => [event.tickerId, event] as const),
  );
  const valuationByTicker = new Map(
    (brief.valuation ?? []).map((row) => [row.tickerId, row] as const),
  );
  const rows = buildWatchlistRows(brief);
  const rowByTicker = new Map(rows.map((row) => [row.tickerId, row] as const));
  const missingEarnings = earningsUnavailable(brief);
  const staleWarning = staleBriefWarning(brief.generatedAt);

  return (
    <main className="markets-page min-h-screen text-[#f4f7f5]">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10 lg:px-8">
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-white/8 pb-6">
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-lime-300">
              Daily markets brief
            </p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
              {formatHumanDate(brief.generatedAt, { withTime: false })}
            </h1>
          </div>
          <nav className="flex flex-wrap gap-2 font-mono text-[10px] uppercase tracking-[0.1em]">
            {[
              ["#watchlist", "Watchlist"],
              ["#pulse", "Sentiment"],
              ["#details", "Ticker notes"],
              ["#insiders", "Insiders"],
              ["#sectors", "Sectors"],
            ].map(([href, label]) => (
              <a
                key={href}
                href={href}
                className="rounded-full border border-white/8 bg-white/3 px-3 py-1.5 text-[#9aa9a1] no-underline hover:border-lime-300/30 hover:text-lime-300"
              >
                {label}
              </a>
            ))}
          </nav>
        </header>

        {staleWarning ? (
          <p
            role="status"
            className="mb-8 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-5 py-4 text-sm leading-relaxed text-amber-200"
          >
            {staleWarning}
          </p>
        ) : null}

        <section id="watchlist" className="mb-10 scroll-mt-6">
          <SectionHeading index={1} title="Watchlist at a glance" />
          <WatchlistSummary
            rows={rows}
            priceNote={priceTimeNote(brief)}
            missingEarnings={missingEarnings}
          />
        </section>

        <section id="pulse" className="mb-10 scroll-mt-6">
          <SectionHeading index={2} title="Market sentiment" />
          {meters.length === 0 ? (
            <p className="italic text-slate-400">No market meters available.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              {meters.map((meter) => (
                <MeterCard key={meter.id} meter={meter} />
              ))}
            </div>
          )}
          {meters.length > 0 ? (
            <p className="mt-4 rounded-2xl border border-white/6 bg-white/2.5 px-5 py-4 text-sm leading-relaxed text-[#9aa9a1]">
              {sentimentSummary(meters)}
            </p>
          ) : null}
        </section>

        <section id="details" className="mb-10 scroll-mt-6">
          <SectionHeading index={3} title="Ticker notes" />
          <div className="space-y-5">
            {TICKERS.map((ticker) => {
              const section = brief.tickers.find((t) => t.id === ticker.id);
              const row = rowByTicker.get(ticker.id);
              const earnings = earningsByTicker.get(ticker.id);
              const valuation = valuationByTicker.get(ticker.id);
              const { signal, noise, emptyMessage } = tickerNews(section);
              const pill =
                TICKER_PILL[ticker.id] ?? "bg-slate-100 text-slate-600";

              return (
                <article
                  key={ticker.id}
                  id={`ticker-${ticker.id}`}
                  className="scroll-mt-6 overflow-hidden rounded-3xl border border-white/8 bg-[#0d1311] transition-colors hover:border-white/14"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/8 px-5 py-4">
                    <div className="min-w-0">
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${pill}`}
                      >
                        {ticker.id}
                      </span>
                      <span className="ml-2 text-lg font-semibold tracking-[-0.02em] text-[#f4f7f5]">
                        {ticker.label}
                      </span>
                      {row?.price != null ? (
                        <div className="mt-1.5 font-mono text-xs text-[#9aa9a1]">
                          {formatPrice(row.price)}
                          {row.drawdownPct != null
                            ? ` · ${row.drawdownPct.toFixed(1)}% vs 52w high`
                            : ""}
                          {row.rsi != null ? ` · RSI ${Math.round(row.rsi)}` : ""}
                        </div>
                      ) : null}
                    </div>
                    {ticker.earningsSymbol && row ? (
                      <TickerEarningsDates event={earnings} note={row.earningsNote} />
                    ) : null}
                  </div>

                  {valuation ? <TickerValueCard valuation={valuation} /> : null}

                  <div className="space-y-3 px-5 py-4">
                    {row?.sessionContext ? (
                      <p className="text-[15px] leading-relaxed text-slate-800">
                        <span className="mr-2 inline-block rounded-full border border-sky-400/20 bg-sky-400/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-300">
                          Session
                        </span>
                        {row.sessionContext}
                      </p>
                    ) : null}
                    {signal.length > 0 ? (
                      <ul className="space-y-2.5">
                        {signal.map((bullet, index) => (
                          <BulletItem
                            key={`${ticker.id}-${index}`}
                            bullet={bullet}
                          />
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[15px] text-slate-500">
                        {emptyMessage}
                      </p>
                    )}
                    {section?.whyItMatters && signal.length > 0 ? (
                      <p className="text-sm leading-relaxed text-[#9aa9a1]">
                        <span className="font-semibold text-[#dce4df]">
                          Why it matters:{" "}
                        </span>
                        {section.whyItMatters}
                      </p>
                    ) : null}
                    <div className="flex flex-col gap-2 pt-1">
                      {noise.length > 0 ? (
                        <Disclosure
                          label={`${noise.length} low-signal headline${noise.length === 1 ? "" : "s"}`}
                        >
                          <ul className="space-y-2.5">
                            {noise.map((bullet, index) => (
                              <BulletItem
                                key={`${ticker.id}-noise-${index}`}
                                bullet={bullet}
                              />
                            ))}
                          </ul>
                        </Disclosure>
                      ) : null}
                      {ticker.tradingViewSymbol ? (
                        <Disclosure label="Price chart with RSI">
                          <TradingViewChart symbol={ticker.tradingViewSymbol} />
                        </Disclosure>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <div id="insiders" className="scroll-mt-6">
          <InsiderTradesSection insiders={brief.insiders} index={4} />
          <WhaleWatchSection whales={brief.whales} index={5} />
        </div>

        <div id="sectors" className="scroll-mt-6">
          <SectorsSection index={6} />
        </div>

        <footer className="border-t border-white/8 pt-6 text-center font-mono text-[10px] uppercase tracking-[0.12em] text-[#65736d]">
          Charts by TradingView · Generated by Daily Emails ·{" "}
          {formatHumanDate(brief.generatedAt)}
        </footer>
      </div>
    </main>
  );
}
