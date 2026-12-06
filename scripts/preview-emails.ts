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
