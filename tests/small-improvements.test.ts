import assert from "node:assert/strict";
import test from "node:test";
import Parser from "rss-parser";
import { normalizeCore } from "@/lib/brief";
import { formatRelativeDay } from "@/lib/dates";
import { isSameStory, uniqueStories } from "@/lib/dedupe";
import { renderBriefHtml, renderOperationsHtml, renderOperationsText, usageWatchDetail } from "@/lib/email";
import { collectNewsFeeds, compactTraffic } from "@/lib/research";
import { briefFixture, operationsFixture, researchFixture } from "./fixtures";

test("search volumes are shortened without overstating them", () => {
  const cases = { "100000+": "100K+", "500000+": "500K+", "1500+": "1.5K+", "1999+": "1.9K+", "2,000,000+": "2M+", "100K+": "100K+", "500+": "500+", "12000": "12K", "—": "—", "rising": "rising" };
  for (const [label, expected] of Object.entries(cases)) assert.equal(compactTraffic(label), expected);
  assert.equal(compactTraffic(undefined), "—");
});

test("Also trending shows search volume, but not a dash when it is unknown", () => {
  const brief = briefFixture();
  brief.trends = { regions: [{ id: "us", label: "United States", items: [
    { rank: 1, title: "storm", titleEn: "storm", approxTraffic: "200K+", newsTitle: "Storm sweeps east" },
    { rank: 2, title: "gold", titleEn: "gold", approxTraffic: "20K+" },
    { rank: 3, title: "chess", titleEn: "chess", approxTraffic: "—" },
  ] }], crossRegion: [] };
  const also = renderBriefHtml(brief).split("Also trending")[1].split("</tr>")[0];
  assert.match(also, /gold&nbsp;<span[^>]*>20K\+<\/span>/);
  assert.match(also, /chess<\/span>/);
});

test("the same story is matched across outlets, but related stories are kept", () => {
  const names = ["AVGO", "Broadcom"];
  assert.ok(isSameStory("Is Broadcom a Millionaire-Maker Stock?", "Is Broadcom a Millionaire-Maker Stock?", names));
  assert.ok(isSameStory("‘Tesla Is a Granny Shot,’ Says Tom Lee", "'Tesla Is a Granny Shot,' Says Tom Lee", ["TSLA", "Tesla"]));
  assert.ok(!isSameStory("Nvidia vs. Broadcom: Which Is the Better AI Chip Stock for 2027?", "Broadcom To Lead The Next Big Wave Of AI Chips After Nvidia, Says Morningstar — Here Are 4 Other Stock Picks For 2027", names));
  assert.ok(!isSameStory("MicroStrategy Buys More Bitcoin Even With Crypto Headed for First Back-to-Back Annual Loss", "Bitcoin On Track For First Ever Back-To-Back Annual Loss", ["BTC", "Bitcoin"]));
  assert.deepEqual(uniqueStories([{ title: "Tesla stock", id: 1 }, { title: "Tesla stock", id: 2 }, { title: "Why Tesla?", id: 3 }], ["Tesla"]).map((item) => item.id), [1, 3]);
});

test("ticker feeds drop repeats and quote pages before the limit is applied", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  const titles = ["Tesla opens a factory in Austin", "Tesla opens a factory in Austin", "SPCX Dec 2026 137.000 call Stock Price, News, Quote & History", ..."abcdefghij".split("").map((id) => `Unrelated${id} report${id} number${id}`)];
  t.mock.method(Parser.prototype, "parseURL", async () => ({ items: titles.map((title, index) => ({ title, link: `https://example.com/${index}`, isoDate: new Date().toISOString() })) }));
  const { tickers } = await collectNewsFeeds();
  assert.equal(tickers.TSLA.length, 8);
  assert.equal(tickers.TSLA.filter((item) => item.title.includes("Austin")).length, 1);
  assert.ok(!tickers.TSLA.some((item) => item.title.includes("Quote")));
});

test("a story the model wrote up twice becomes one bullet with the stronger label", () => {
  const research = researchFixture();
  research.tickers.TSLA = ["Tesla opens Austin factory", "Tesla recalls trucks"].map((title, index) => ({ title, link: `https://example.com/${index}`, publishedAt: research.collectedAt }));
  const bullet = (text: string, flag: "Noise" | "Watch" | "Actionable", sourceIndex: number) => ({ text, flag, sourceIndex });
  const { tickers } = normalizeCore({ tickers: [{ id: "TSLA", label: "Tesla", whyItMatters: "x", overnightOpener: undefined, bullets: [
    bullet("Tesla has a new plant.", "Watch", 0), bullet("Tesla recalled trucks.", "Watch", 1), bullet("Tesla opened a factory in Austin.", "Actionable", 0),
  ] }], people: [] }, research);
  assert.deepEqual(tickers[0].bullets.map((item) => [item.text, item.flag]), [["Tesla opened a factory in Austin.", "Actionable"], ["Tesla recalled trucks.", "Watch"]]);
});

test("quota alerts take one short line and still date cached readings", () => {
  const operations = operationsFixture();
  const alert = operations.usage.watch.find((metric) => metric.id === "blob-advanced-ops")!;
  assert.equal(usageWatchDetail(alert), "1,362 / 2,000 ops · last 30 days");
  assert.match(usageWatchDetail({ ...alert, detail: `${alert.detail} · cached 2 Oct 2026, 09:00 UTC` }), /last 30 days · cached 2 Oct 2026, 09:00 UTC$/);
  assert.match(
    usageWatchDetail({ ...alert, id: "resend-daily", unit: "emails", used: 72, limit: 100, detail: "72 / 100 emails (sent + received) · observed 2 Oct 2026, 09:00 UTC · resets 3 Oct 2026, 00:00 UTC · collected before both daily emails are sent" }),
    /^72 \/ 100 emails · resets 3 Oct 2026, 00:00 UTC$/,
  );
  assert.ok(renderOperationsHtml(operations).includes("1,362 / 2,000 ops · last 30 days"));
  // The exact reporting window is still in the plain-text usage section.
  assert.match(renderOperationsText(operations), /VERCEL USAGE[\s\S]*3 Sept 2026, 09:00 UTC–3 Oct 2026/);
});

test("dates use one day-month-year style", () => {
  const now = new Date("2026-12-22T15:00:00Z");
  assert.equal(formatRelativeDay("2026-12-01", now), "1 Dec");
  assert.equal(formatRelativeDay("2025-12-01", now), "1 Dec 2025");
  assert.equal(formatRelativeDay("2026-12-21", now), "yesterday");
});
