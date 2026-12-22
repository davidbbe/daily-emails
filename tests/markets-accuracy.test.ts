import assert from "node:assert/strict";
import test from "node:test";
import { bandFromGaugeScore } from "@/lib/fear-greed-gauge";
import type { MarketsBrief } from "@/lib/markets-brief";
import { priceTimeNote, staleBriefWarning, tickerNews } from "@/lib/markets-view";
import { sentimentSummary, type FearGreedMeter } from "@/lib/sentiment";
import { checkedFlag } from "@/lib/signal";
import { valuationContextLine, valueStanceFor, type TickerValuation } from "@/lib/valuation";

const value = (fields: Partial<TickerValuation>): TickerValuation => ({ tickerId: "X", quoteSymbol: "X", sourceUrl: "", ...fields });

test("valuation labels follow fixed rules and need a price history", () => {
  // Real figures from 21 Dec 2026, when similar discounts got different AI labels.
  assert.equal(valueStanceFor(value({ pe: 23.609, pe5yAvg: 31.223, roic: 0.285, fcfYield: 0.018 })), "Cheap");
  assert.equal(valueStanceFor(value({ pe: 42.003, pe5yAvg: 57.037, roic: 0.352, fcfYield: 0.024 })), "Cheap");
  assert.equal(valueStanceFor(value({ pe: 24.295, pe5yAvg: 22.374 })), "Fair");
  assert.equal(valueStanceFor(value({ pe: 432.145, pe5yAvg: 170.43 })), "Rich");
  assert.equal(valueStanceFor(value({ pe: 25.666, forwardPe: 43.286 })), undefined);
  assert.equal(valueStanceFor(value({ forwardPe: 20, pe5yAvg: 30 })), undefined);
  for (const weak of [{ roic: 0.03 }, { fcfYield: -0.01 }, { netDebtEbitda: 6 }]) {
    assert.equal(valueStanceFor(value({ pe: 10, pe5yAvg: 20, ...weak })), "Trap");
  }
  assert.equal(valuationContextLine(value({ pe: 25.666, forwardPe: 43.286 })), "PE 25.7× (no 5y average) · Forward PE 43.3×");
});

test("signal labels are corrected when the headline contradicts them", () => {
  const micron = ["MU", "Micron"];
  const tesla = ["TSLA", "Tesla"];
  assert.equal(checkedFlag("Actionable", "Micron CEO drops a bombshell after Micron’s huge earnings beat", micron), "Noise");
  assert.equal(checkedFlag("Noise", "Tesla Stock Jumped 13% in a Week. At 432 Times Earnings, Time to Take Profits?", tesla), "Watch");
  assert.equal(checkedFlag("Actionable", "MU Stock Flashes Death Cross After 2026 Rally: Analyst Warns of a Potential 40% Drop in Micron Shares", micron), "Watch");
  assert.equal(checkedFlag("Actionable", "Analysts Slash Nvidia Price Targets and Turn Bullish on Broadcom", ["AVGO", "Broadcom"]), "Watch");
  assert.equal(checkedFlag("Actionable", "Broadcom Is Reportedly Co-Signing OpenAI’s Chip Bill", ["AVGO", "Broadcom"]), "Watch");
  for (const headline of ["Citi Trims Its Microsoft Stock Target to $650 and Stays a Buyer", "SpaceX (Space Exploration Technologies) : Buy rating from Jefferies", "RBC Names Meta a 2027 Best Idea as Meta Stock Rises 3%"]) {
    assert.equal(checkedFlag("Actionable", headline, ["X"]), "Watch");
  }
  assert.equal(checkedFlag("Actionable", undefined, tesla), "Watch");
  // Real company news keeps its label, including results that mention analysts.
  for (const headline of ["Micron beats analyst estimates and raises guidance", "Micron tops analysts' expectations", "Micron tops analyst expectations", "Micron signs $2 billion supply deal", "Micron stock jumps 9% after earnings beat"]) {
    assert.equal(checkedFlag("Actionable", headline, micron), "Actionable");
  }
  // Small, hypothetical or other companies' moves stay Noise.
  for (const headline of ["Tesla stock rises 1.2%", "Tesla could be 48% undervalued", "Tesla sales are up to 10% cheaper", "Rivian fell 20%, and Tesla fans noticed"]) {
    assert.equal(checkedFlag("Noise", headline, tesla), "Noise");
  }
});

const meter = (id: FearGreedMeter["id"], reading: number | null): FearGreedMeter => ({ id, label: id, value: reading, band: null, sourceUrl: "" });

test("the sentiment line covers every meter with the bands shown on the cards", () => {
  assert.equal(
    sentimentSummary([meter("cnn", 38.6), meter("crypto", 14), meter("vix", 17.79)]),
    "Mixed: Stocks 39 (Fear) · Crypto 14 (Extreme Fear) · VIX 17.79 (Greed).",
  );
  assert.equal(sentimentSummary([meter("cnn", 30), meter("crypto", null), meter("vix", 22)]), "Leaning fearful: Stocks 30 (Fear) · VIX 22.00 (Neutral). Unavailable today: Crypto.");
  assert.equal(sentimentSummary([meter("cnn", null)]), "Sentiment meters are unavailable today.");
  assert.deepEqual([24, 25, 42, 45, 55, 56, 75, 76].map(bandFromGaugeScore), ["Extreme Fear", "Fear", "Fear", "Neutral", "Neutral", "Greed", "Greed", "Extreme Greed"]);
});

test("old briefs are flagged only after a daily run was missed", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  assert.equal(staleBriefWarning("2026-12-22T09:30:00Z", now), undefined);
  // A run at 09:00 one day and 10:00 the next is still on schedule.
  assert.equal(staleBriefWarning("2026-12-21T09:30:00Z", now), undefined);
  assert.match(staleBriefWarning("2026-12-21T08:00:00Z", now)!, /is 28 hours old.*21 Dec 2026, 08:00 UTC/);
  assert.match(staleBriefWarning("2026-12-18T09:00:00Z", now)!, /is 4 days old/);
  assert.ok(staleBriefWarning("", now));
});

test("price times separate stock sessions from live Bitcoin and name delayed quotes", () => {
  const quote = (tickerId: string, asOf: string) => ({ tickerId, label: tickerId, price: 1, asOf });
  const brief = { generatedAt: "2026-12-21T10:00:00Z", sentiment: { tickers: [quote("TSLA", "2026-12-18T21:00:00.000Z"), quote("BTC", "2026-12-21T09:58:10.000Z")] } } as unknown as MarketsBrief;
  assert.equal(priceTimeNote(brief), "Stock prices and RSI: last trade 18 Dec 2026, 21:00 UTC · BTC: live price at 21 Dec 2026, 09:58 UTC");
  brief.sentiment.tickers.push(quote("MU", "2026-12-17T21:00:00.000Z"));
  assert.match(priceTimeNote(brief), /21:00 UTC \(MU: 17 Dec 2026, 21:00 UTC\)/);
});

test("a feed outage is not described as low-signal coverage", () => {
  const section = (text: string, sourceUrl?: string) => ({ id: "MU", label: "Micron (MU)", whyItMatters: "", overnightOpener: "", bullets: [{ text, flag: "Noise" as const, sourceUrl }] });
  assert.deepEqual(tickerNews(section("News feed unavailable today.")), { signal: [], noise: [], emptyMessage: "News feed unavailable today." });
  const soft = tickerNews(section("An opinion piece.", "https://example.com"));
  assert.equal(soft.noise.length, 1);
  assert.equal(soft.emptyMessage, "Only low-signal coverage in the last 24 hours.");
});
