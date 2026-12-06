/** Offline HTML previews: no provider requests, AI credits, delivery or shared writes. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderBriefHtml, renderBriefText, renderOperationsHtml, renderOperationsText } from "@/lib/email";
import { briefFixture, operationsFixture } from "../tests/fixtures";
import { rapidApiFixture } from "../tests/rapidapi-fixture";
import type { GcpBillingDay } from "@/lib/gcp-billing";
import { rapidApiChartAttachments, rapidApiChartId } from "@/lib/rapidapi-chart";
import { gcpBillingChartAttachments, GCP_COST_CHART_ID } from "@/lib/gcp-billing-chart";
import type { OperationsReport } from "@/lib/email";

const output = path.resolve(".data/email-preview");
const operations = operationsFixture();
const gatewayRolling = operationsFixture();
gatewayRolling.usage.metrics = gatewayRolling.usage.metrics.map(metric => metric.id === "ai-gateway" ? {
  ...metric, used: 0.60476, percent: 12.1,
  detail: "15 Sept 2026, 11:06 UTC–15 Oct 2026, 11:06 UTC · rolling last 30 days · Gateway account total · Vercel Observability metrics; recent usage is provisional · $4.47 credit balance · $1.64 lifetime spend · $5.00 configured 30-day budget; not a provider cap",
} : metric);
const gatewayFree = operationsFixture();
gatewayFree.usage.metrics = gatewayFree.usage.metrics.map(metric => metric.id === "ai-gateway" ? {
  id: "ai-gateway", label: "AI Gateway lifetime spend", used: 1.64, limit: null,
  unit: "USD", percent: 0, available: true, limitBasis: "snapshot", source: "live",
  detail: "Gateway account total · observed 15 Oct 2026, 10:00 UTC · $4.47 credit balance · Rolling 30-day spend unavailable: Vercel metrics temporarily unavailable.",
} : metric);
operations.generatedAt = rapidApiFixture().observedAt;
operations.usage.rapidApi = { available: true, snapshot: rapidApiFixture(), detail: "Offline example: recorded attempts only. Untracked days are not zero; costs are estimates." };
const month = operationsFixture();
month.usage.rapidApi = operations.usage.rapidApi;
const rapidApiFull = operationsFixture();
rapidApiFull.generatedAt = rapidApiFixture().observedAt;
rapidApiFull.usage.rapidApi = { available: true, snapshot: rapidApiFixture("2026-09-09T10:51:00.000Z"), detail: "Offline example: both billing periods contain recorded attempts; costs are estimates." };
const billing = month.gcpBilling!;
billing.startDate = "2026-09-01";
billing.endDate = "2026-09-30";
billing.previousStartDate = "2026-08-01";
billing.previousEndDate = "2026-08-30";
billing.days = Array.from({ length: 30 }, (_, i): GcpBillingDay => ({
  date: `2026-09-${String(i + 1).padStart(2, "0")}`,
  costs: i === 29 ? {} : { "Places API": i >= 14 && i < 21 ? -0.1 : 0.15, "Gemini API": i >= 14 && i < 21 ? 0 : 0.08 },
  billedEvents: i === 29 ? null : 30 + (i % 7) * 10,
}));
for (const service of billing.services) service.usageCost = Number(billing.days.reduce((sum, day) => sum + (day.costs[service.name] ?? 0), 0).toFixed(2));
billing.total = Number(billing.services.reduce((sum, service) => sum + service.usageCost, 0).toFixed(2));
const brief = {
  ...briefFixture(),
  generatedAt: operations.generatedAt,
  people: [{ id: "huang", name: "Jensen Huang", summary: "Example announcement for layout review.", items: [{ summary: "Example announcement for layout review.", sourceUrl: "https://example.com/announcement", sourceName: "Example source" }] }],
  sites: operations.sites,
  gcpBilling: operations.gcpBilling,
};

/** Illustrative full brief for layout review: example content, offline placeholder images. */
const swatch = (hue: number, h = 240) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="${h}"><rect width="100%" height="100%" fill="hsl(${hue},45%,72%)"/></svg>`)}`;
const fullBrief = {
  ...brief,
  people: [
    { id: "huang", name: "Jensen Huang", summary: "", items: [{ summary: "Huang said data-center demand for the next chip generation is still ahead of supply into 2027.", sourceUrl: "https://example.com/huang", sourceName: "Example News" }] },
    { id: "altman", name: "Sam Altman", summary: "", items: [{ summary: "Altman said OpenAI will prioritize revenue growth over user count ahead of a possible listing.", sourceUrl: "https://example.com/altman", sourceName: "Example Wire" }] },
    { id: "trump", name: "Donald Trump", summary: "", items: [{ summary: "Trump said new tariffs on imported semiconductors will take effect next month.", quote: "Starting next month, every chip that comes into our Country without being made here will pay a very big tariff. We will bring the jobs back, and we will do it fast, faster than anyone thought possible, because that is what we do, and the companies know it, and they are already calling.", sourceUrl: "https://example.com/post", sourceName: "Truth Social" }] },
  ],
  trends: {
    regions: [
      { id: "us" as const, label: "United States", items: [
        { rank: 1, title: "tornado watch", titleEn: "tornado watch", approxTraffic: "200K+", newsTitle: "Multiple tornadoes reported as storm sweeps east", newsSource: "Example News", newsUrl: "https://example.com/storm" },
        { rank: 2, title: "fortnite player count", titleEn: "fortnite player count", approxTraffic: "200K+" },
        { rank: 3, title: "weather forecast", titleEn: "weather forecast", approxTraffic: "100K+" },
        { rank: 4, title: "holiday gift ideas", titleEn: "holiday gift ideas", approxTraffic: "50K+", newsTitle: "The most-searched gifts of the season", newsSource: "Example Shop", newsUrl: "https://example.com/gifts" },
        { rank: 5, title: "chernobyl fungus", titleEn: "chernobyl fungus", approxTraffic: "20K+" },
        { rank: 6, title: "snl host", titleEn: "snl host", approxTraffic: "20K+" },
        { rank: 7, title: "nba scores", titleEn: "nba scores", approxTraffic: "20K+" },
      ] },
      { id: "thailand" as const, label: "Thailand", items: [
        { rank: 1, title: "Royal decorations 2569", titleEn: "Royal decorations 2569", approxTraffic: "10K+" },
        { rank: 2, title: "Old car for EV", titleEn: "Old car for EV", approxTraffic: "2K+", descriptionEn: "Interest is rising in a proposed program to trade older cars for electric vehicles." },
        { rank: 3, title: "Japan", titleEn: "Japan", approxTraffic: "500+", descriptionEn: "Searches are up after news about the Christmas KFC tradition in Japan.", newsTitleEn: "Why Japan eats KFC on Christmas", newsSource: "Example Thai News", newsUrl: "https://example.com/kfc" },
      ] },
    ],
    crossRegion: ["Gold"],
  },
  reddit: [
    { id: "pics", label: "r/pics", window: "day" as const, posts: [
      { title: "A planter on Larkin Street in San Francisco", permalink: "https://www.reddit.com/r/pics/comments/a/", thumbnail: swatch(20, 300) },
      { title: "This perfect photo of my pup", permalink: "https://www.reddit.com/r/pics/comments/b/", thumbnail: swatch(140) },
      { title: "Sunrise over the bay this morning", permalink: "https://www.reddit.com/r/pics/comments/c/", thumbnail: swatch(210, 180) },
      { title: "My dog on a walk yesterday", permalink: "https://www.reddit.com/r/pics/comments/d/", thumbnail: swatch(300) },
    ] },
    { id: "generativeAI", label: "r/generativeAI", window: "day" as const, posts: [
      { title: "Every image in this card game is generated. What we banned so it would stop looking generated", permalink: "https://www.reddit.com/r/generativeAI/comments/e/", thumbnail: swatch(260) },
      { title: "Open source AI is heading next level", permalink: "https://www.reddit.com/r/generativeAI/comments/f/" },
      { title: "Video model alternatives?", permalink: "https://www.reddit.com/r/generativeAI/comments/g/" },
    ] },
  ],
};

await mkdir(output, { recursive: true });
async function operationsPreview(report: OperationsReport, name: string) {
  const [rapidApiCharts, billingCharts] = await Promise.all([rapidApiChartAttachments(report.usage.rapidApi), gcpBillingChartAttachments(report.gcpBilling)]);
  const attachments = [...billingCharts, ...rapidApiCharts];
  const sources: Record<number, string | null> = { 0: null, 1: null };
  let billingSource: string | null = null;
  for (const attachment of attachments) {
    const filename = `${name}-${attachment.filename}`;
    await writeFile(path.join(output, filename), Buffer.from(attachment.content, "base64"));
    if (attachment.content_id === GCP_COST_CHART_ID) billingSource = filename;
    else {
      const index = attachment.content_id === rapidApiChartId(0) ? 0 : 1;
      sources[index] = filename;
    }
  }
  return renderOperationsHtml(report, sources, billingSource);
}
for (const [filename, content] of [
  ["brief.html", renderBriefHtml(brief)],
  ["brief.txt", renderBriefText(brief)],
  ["brief-full.html", renderBriefHtml(fullBrief)],
  ["brief-full.txt", renderBriefText(fullBrief)],
  ["brief-mobile.html", '<!doctype html><html><head><title>Mobile brief preview</title></head><body style="margin:0;background:#e2e8f0"><iframe title="390px mobile preview" src="brief-full.html" style="width:390px;height:3000px;border:0;display:block;margin:auto;"></iframe></body></html>'],
  ["operations.html", await operationsPreview(operations, "operations")],
  ["operations.txt", renderOperationsText(operations)],
  ["operations-gateway-free.html", await operationsPreview(gatewayFree, "operations-gateway-free")],
  ["operations-gateway-rolling.html", await operationsPreview(gatewayRolling, "operations-gateway-rolling")],
  ["operations-month.html", await operationsPreview(month, "operations-month")],
  ["operations-rapidapi-full.html", await operationsPreview(rapidApiFull, "operations-rapidapi-full")],
  ["operations-mobile.html", '<!doctype html><html><head><title>Mobile email preview</title></head><body style="margin:0;background:#e2e8f0"><iframe title="390px mobile preview" src="operations-month.html" style="width:390px;height:3600px;border:0;display:block;margin:auto;"></iframe></body></html>'],
]) {
  const file = path.join(output, filename);
  await writeFile(file, content);
  console.log(file);
}
