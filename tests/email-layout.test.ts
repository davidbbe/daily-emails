import assert from "node:assert/strict";
import test from "node:test";
import {
  briefPreheader,
  renderBriefHtml,
  renderBriefText,
  renderOperationsHtml,
  siteTotals,
  splitTrendItems,
  trimQuote,
  REDDIT_EMAIL_IMAGES,
  REDDIT_EMAIL_TEXT_POSTS,
} from "@/lib/email";
import { redditPostsFromArchive } from "@/lib/reddit";
import type { BriefTrendItem } from "@/lib/trends";
import { briefFixture, operationsFixture } from "./fixtures";

const trend = (rank: number, title: string, extra: Partial<BriefTrendItem> = {}): BriefTrendItem => ({
  rank, title, titleEn: title, approxTraffic: "20K+", ...extra,
});

test("trends with a headline or description get rows; bare search terms share one line", () => {
  const items = [
    trend(1, "bare one"),
    trend(2, "storm", { newsTitle: "Storm sweeps east", newsUrl: "https://example.com/storm" }),
    trend(3, "ev swap", { descriptionEn: "A proposed program to trade older cars for EVs." }),
    trend(4, "bare two"),
  ];
  const { withContext, bare } = splitTrendItems(items);
  assert.deepEqual(withContext.map((item) => item.rank), [2, 3]);
  assert.deepEqual(bare.map((item) => item.rank), [1, 4]);

  const brief = briefFixture();
  brief.trends = { regions: [{ id: "us", label: "United States", items }], crossRegion: [] };
  const html = renderBriefHtml(brief);
  assert.match(html, /Also trending/);
  assert.ok(html.indexOf("Storm sweeps east") < html.indexOf("Also trending"));
  assert.ok(html.indexOf("Also trending") < html.indexOf("bare two"));
  // Plain text keeps every trend in rank order.
  const text = renderBriefText(brief);
  assert.ok(text.indexOf("#1 bare one") < text.indexOf("#2 storm"));
});

test("long quotes are trimmed at a word boundary and the preheader leads with real content", () => {
  const long = `${"Every chip made abroad will pay a very big tariff ".repeat(8)}end`;
  const trimmed = trimQuote(long);
  assert.ok(trimmed.length <= 221);
  assert.ok(trimmed.endsWith("…"));
  assert.ok(!/\s…$/.test(trimmed));
  assert.equal(trimQuote("Short quote."), "Short quote.");

  const brief = briefFixture();
  assert.match(briefPreheader(brief), /Past 24 hours/);
  brief.people = [{ id: "huang", name: "Jensen Huang", summary: "Demand is ahead of supply.", items: [{ summary: "Demand is ahead of supply.", quote: long, sourceUrl: "https://example.com/a" }] }];
  brief.trends = { regions: [{ id: "us", label: "United States", items: [trend(1, "tornado watch"), trend(2, "gold")] }], crossRegion: [] };
  assert.equal(briefPreheader(brief), "Demand is ahead of supply. · Trending: tornado watch, gold");
  const html = renderBriefHtml(brief);
  assert.ok(!html.includes(long), "full quote stays out of the HTML");
  assert.ok(html.includes("Demand is ahead of supply. · Trending: tornado watch, gold"));
});

test("Reddit shows a capped image row and a few text titles per subreddit", () => {
  const brief = briefFixture();
  const images = Array.from({ length: 5 }, (_, i) => ({ title: `Image ${i}`, permalink: `https://www.reddit.com/r/pics/comments/i${i}/`, thumbnail: `https://preview.redd.it/i${i}.jpeg?width=320` }));
  const texts = Array.from({ length: 5 }, (_, i) => ({ title: `Text ${i}`, permalink: `https://www.reddit.com/r/pics/comments/t${i}/` }));
  brief.reddit = [{ id: "pics", label: "r/pics", window: "day", posts: [...images, ...texts] }];
  const html = renderBriefHtml(brief);
  assert.equal((html.match(/<img /g) ?? []).length, REDDIT_EMAIL_IMAGES);
  assert.ok(html.includes(`Text ${REDDIT_EMAIL_TEXT_POSTS - 1}`));
  assert.ok(!html.includes(`Text ${REDDIT_EMAIL_TEXT_POSTS}`));
  assert.ok(!html.includes(`Image ${REDDIT_EMAIL_IMAGES}`));
});

test("direct Reddit image posts use a sized preview instead of the full original", () => {
  const now = Date.UTC(2026, 11, 6, 12);
  const [post] = redditPostsFromArchive("pics", [{
    id: "big", title: "Big photo", score: 500, created_utc: now / 1000 - 3600,
    url: "https://i.redd.it/big.jpeg",
    preview: { images: [{ source: { url: "https://preview.redd.it/big.jpeg?width=4000&amp;s=a", width: 4000 }, resolutions: [
      { url: "https://preview.redd.it/big.jpeg?width=216&amp;s=b", width: 216 },
      { url: "https://preview.redd.it/big.jpeg?width=320&amp;s=c", width: 320 },
      { url: "https://preview.redd.it/big.jpeg?width=640&amp;s=d", width: 640 },
    ] }] },
  }], 1, now);
  assert.equal(post.thumbnail, "https://preview.redd.it/big.jpeg?width=320&s=c");
});

test("operations email summarizes users across sites and lists every site in one table", () => {
  const report = operationsFixture();
  report.sites[1] = { ...report.sites[1], error: "Property access denied" };
  const totals = siteTotals(report.sites);
  assert.equal(totals.reporting, 3);
  assert.equal(totals.users, 360);
  assert.equal(totals.delta, 20);
  const html = renderOperationsHtml(report);
  assert.match(html, /Users yesterday/);
  assert.match(html, /\+20% vs prior day · 3 of 4 sites/);
  assert.match(html, /Property access denied/);
  for (const site of report.sites) assert.ok(html.includes(site.label));
  assert.doesNotMatch(html, /Users · last 7 days/);
});
