import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { renderToStaticMarkup } from "react-dom/server";
import { meaningfulSessionContext } from "@/lib/brief";
import {
  collectEarningsCalendar,
  latestNasdaqReportDate,
  parseNasdaqReportText,
} from "@/lib/earnings";
import type { MarketsBrief } from "@/lib/markets-brief";
import {
  buildWatchlistRows,
  earningsUnavailable,
  formatEarningsWhen,
  formatPrice,
  upcomingEarnings,
} from "@/lib/markets-view";
import { meaningfulTrendDescription } from "@/lib/trends";
import { briefFixture, hideDurableStores } from "./fixtures";

const TODAY = new Date(Date.UTC(2026, 11, 6));

test("Nasdaq earnings text separates announced dates, estimates, timing, and past dates", () => {
  assert.deepEqual(
    parseNasdaqReportText("Micron is expected* to report earnings on  12/17/2026 after market close.  Based on 8 analysts' forecasts…", TODAY),
    { nextDate: "2026-12-17", nextConfirmed: true, nextTiming: "after-close" },
  );
  assert.deepEqual(
    parseNasdaqReportText("Tesla is estimated to report earnings on  01/27/2027. The upcoming earnings date is derived from an algorithm.", TODAY),
    { nextDate: "2027-01-27", nextConfirmed: false },
  );
  assert.equal(parseNasdaqReportText("X is expected* to report earnings on 12/01/2026 before market open.", TODAY).nextDate, undefined);
  assert.deepEqual(parseNasdaqReportText("Our vendor hasn't provided us with the upcoming earnings report date.", TODAY), {});
  assert.equal(
    latestNasdaqReportDate({ data: { earningsSurpriseTable: { rows: [{ dateReported: "6/24/2026" }, { dateReported: "9/30/2026" }, { dateReported: "bad" }] } } }),
    "2026-09-30",
  );
});

test("earnings fall back to Stock Analysis and report tickers whose sources all failed", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("api.nasdaq.com") && url.includes("/MU/")) {
      return url.includes("earnings-date")
        ? Response.json({ data: { reportText: "is expected* to report earnings on 12/17/2099 after market close." } })
        : Response.json({ data: { earningsSurpriseTable: { rows: [{ dateReported: "9/30/2026" }] } } });
    }
    if (url.includes("api.nasdaq.com") && url.includes("/CRCL/") && url.includes("earnings-surprise")) {
      return Response.json({ data: { earningsSurpriseTable: { rows: [{ dateReported: "11/4/2026" }] } } });
    }
    if (url.includes("api.nasdaq.com")) return new Response("blocked", { status: 403 });
    if (url.includes("stockanalysis.com") && url.includes("/tsla/")) {
      return Response.json({ data: [{ date: "2099-01-27", confirmed: false }, { date: "2026-10-21", eps_actual: 0.2 }] });
    }
    if (url.includes("stockanalysis.com") && url.includes("/meta/")) return Response.json({ data: [] });
    return new Response("down", { status: 503 });
  });
  const { events, failed } = await collectEarningsCalendar();
  assert.deepEqual(events.find((event) => event.tickerId === "MU"), {
    tickerId: "MU", previousDate: "2026-09-30", nextDate: "2099-12-17", nextConfirmed: true, nextTiming: "after-close",
  });
  assert.deepEqual(events.find((event) => event.tickerId === "TSLA"), {
    tickerId: "TSLA", previousDate: "2026-10-21", nextDate: "2099-01-27", nextConfirmed: false,
  });
  // META: Nasdaq failed and Stock Analysis answered with no dates — still an outage, not "no date".
  assert.ok(failed.includes("META"));
  assert.ok(!events.some((event) => event.tickerId === "META"));
  // CRCL: the last report loaded but the next date did not, so it must not read as "not announced".
  assert.equal(events.find((event) => event.tickerId === "CRCL")?.previousDate, "2026-11-04");
  assert.ok(failed.includes("CRCL"));
  assert.ok(!failed.includes("TSLA"), "a fallback date is a successful check");
  assert.ok(failed.includes("AVGO") && failed.includes("MSFT"));
  assert.ok(!failed.includes("BTC"), "tickers without an earnings symbol are never checked");
});

test("filler session context and trend descriptions are dropped", () => {
  for (const filler of ["Session context unavailable today.", "Quiet overnight — no notable session headlines.", "  "]) {
    assert.equal(meaningfulSessionContext(filler), "");
  }
  assert.equal(meaningfulSessionContext("BTC rebounded overnight."), "BTC rebounded overnight.");
  assert.equal(
    meaningfulTrendDescription("This term is trending with over 10,000 searches, indicating significant public interest. The specific reason for the surge in searches is not specified in the provided news."),
    undefined,
  );
  assert.equal(
    meaningfulTrendDescription("Searches are up after news that KFC is a Christmas tradition in Japan."),
    "Searches are up after news that KFC is a Christmas tradition in Japan.",
  );
});

test("trend descriptions are never cut at an abbreviation or a decimal point", () => {
  for (const whole of [
    "Suriya explained the closure of Summit Electronic Co. Ltd. , stating his son's interest in other businesses.",
    "Suriya explained why Summit Electronic Co. Ltd. closed. His son prefers other businesses.",
    "Dr. Somchai met the U.S. Senate about a 1.5 million baht grant.",
  ]) assert.equal(meaningfulTrendDescription(whole), whole);

  // The sentence that produced "Ltd. , stating…" is filler as a whole, so nothing is left of it.
  assert.equal(
    meaningfulTrendDescription("Suriya is trending after the closure of Summit Electronic Co. Ltd. , stating his son's interest in other businesses."),
    undefined,
  );
  // A company name or initials can still end a sentence.
  for (const [text, kept] of [
    ["Searches follow a new phone from Apple Inc. The reason is not specified.", "Searches follow a new phone from Apple Inc."],
    ["Searches follow a storm in the U.S. The reason is not specified.", "Searches follow a storm in the U.S."],
  ]) assert.equal(meaningfulTrendDescription(text), kept);
});

function marketsFixture(): MarketsBrief {
  const brief = briefFixture();
  return {
    generatedAt: "2026-12-06T10:00:00.000Z",
    sentiment: {
      ...brief.sentiment,
      tickers: [
        { tickerId: "AVGO", label: "Broadcom (AVGO)", price: 317.18, drawdownFromHighPct: -35.9, rsi14: 46.2 },
        { tickerId: "BTC", label: "Bitcoin (BTC)", price: 44566.4, rsi14: 17, error: undefined },
        { tickerId: "MU", label: "Micron (MU)", error: "Quote unavailable", price: 1 },
      ],
    },
    tickers: [
      { id: "AVGO", label: "Broadcom (AVGO)", overnightOpener: "Session context unavailable today.", whyItMatters: "Earnings week.", bullets: [
        { text: "Low-signal chatter.", flag: "Noise" },
        { text: "Earnings are due this week.", flag: "Watch", sourceUrl: "https://example.com/avgo" },
      ] },
      { id: "BTC", label: "Bitcoin (BTC)", overnightOpener: "BTC rebounded overnight.", whyItMatters: "Flows.", bullets: [
        { text: "Old wallets moved coins.", flag: "Watch" },
        { text: "ETF inflows resumed.", flag: "Actionable" },
      ] },
    ],
    earningsCalendar: [
      { tickerId: "AVGO", label: "Broadcom (AVGO)", nextDate: "2026-12-09", nextConfirmed: true, nextTiming: "after-close" },
      { tickerId: "TSLA", label: "Tesla (TSLA)", nextDate: "2027-01-27", nextConfirmed: false },
    ],
    earningsUnavailable: ["MSFT"],
    valuation: [{ tickerId: "AVGO", quoteSymbol: "AVGO", sourceUrl: "https://example.com", pe: 42, pe5yAvg: 57, forwardPe: 18.3 }],
    insiders: brief.insiders,
    whales: brief.whales,
  };
}

test("watchlist rows combine saved quotes, valuation, earnings, and the strongest headline", () => {
  const rows = buildWatchlistRows(marketsFixture());
  const avgo = rows.find((row) => row.tickerId === "AVGO")!;
  assert.equal(avgo.price, 317.18);
  assert.equal(avgo.stance, "Cheap");
  assert.equal(avgo.stanceBasis, "42.0× vs 57.0× avg");
  assert.deepEqual(["MU", "MSFT", "BTC"].map((id) => rows.find((row) => row.tickerId === id)!.earningsNote), ["Not announced", "Unavailable", "—"]);
  assert.deepEqual(avgo.earnings, { date: "2026-12-09", daysAway: 3, confirmed: true, timing: "after-close" });
  assert.equal(avgo.topSignal?.flag, "Watch");
  assert.equal(avgo.sessionContext, "");
  const btc = rows.find((row) => row.tickerId === "BTC")!;
  assert.equal(btc.topSignal?.text, "ETF inflows resumed.");
  assert.equal(btc.sessionContext, "BTC rebounded overnight.");
  assert.equal(rows.find((row) => row.tickerId === "MU")!.price, undefined, "errored quotes are not shown as prices");
  assert.deepEqual(upcomingEarnings(rows).map((row) => row.tickerId), ["AVGO"]);
  assert.equal(formatEarningsWhen(avgo.earnings!), "in 3d · after close");
  assert.equal(formatEarningsWhen(rows.find((row) => row.tickerId === "TSLA")!.earnings!), "in 52d · est.");
  assert.equal(formatPrice(44566.4), "$44,566");
  assert.equal(formatPrice(317.18), "$317.18");
});

test("briefs saved before earnings outages were tracked treat an empty calendar as unavailable", () => {
  const legacy = { ...marketsFixture(), earningsCalendar: [], earningsUnavailable: undefined };
  assert.ok(earningsUnavailable(legacy).includes("MU"));
  assert.ok(!earningsUnavailable(legacy).includes("BTC"));
  assert.deepEqual(earningsUnavailable(marketsFixture()), ["MSFT"]);
});

test("markets page leads with the watchlist and keeps charts, noise, and 13Fs collapsed", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "daily-emails-view-"));
  const oldDirectory = process.cwd();
  const oldEnv = { ...process.env };
  t.after(async () => { process.chdir(oldDirectory); process.env = oldEnv; await rm(directory, { recursive: true, force: true }); });
  process.chdir(directory);
  Object.assign(process.env, { NODE_ENV: "development" });
  for (const key of ["VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "MARKETS_PAGE_SECRET"]) delete process.env[key];
  hideDurableStores();
  const payload = marketsFixture();
  payload.whales = { ...payload.whales!, quarterLabel: "Q3 2026", briefing: "Funds bought tech.", clusteredBuys: [{ ticker: "META", name: "Meta", buyerCount: 16 } as never] };
  await mkdir(path.join(directory, ".data"));
  await writeFile(path.join(directory, ".data/markets-latest.json"), JSON.stringify(payload));
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected provider call"); });
  const { default: MarketsPage } = await import("../src/app/markets/[token]/page");
  const html = renderToStaticMarkup(await MarketsPage({ params: Promise.resolve({ token: "dev-markets-secret" }) }));

  const order = ["Watchlist at a glance", "Market sentiment", "Ticker notes", "Superinvestor 13Fs", "Sector ETFs"].map((label) => html.indexOf(`>${label}</h2>`));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), `section order ${order}`);
  assert.match(html, /Earnings next 14 days/);
  assert.match(html, /in 3d · after close/);
  assert.doesNotMatch(html, /Session context unavailable/);
  assert.match(html, /BTC rebounded overnight/);
  assert.match(html, /1 low-signal headline</);
  assert.match(html, /Most-bought:/);
  // Every chart sits in a closed <details>; none render open.
  assert.doesNotMatch(html, /<details[^>]*open/);
  assert.match(html, /Earnings dates could not be checked for MSFT/);
  assert.match(html, /Not announced/);
  assert.match(html, /This brief is \d+ days old/);
  payload.generatedAt = new Date().toISOString();
  await writeFile(path.join(directory, ".data/markets-latest.json"), JSON.stringify(payload));
  const fresh = renderToStaticMarkup(await MarketsPage({ params: Promise.resolve({ token: "dev-markets-secret" }) }));
  assert.doesNotMatch(fresh, /This brief is/);
});
