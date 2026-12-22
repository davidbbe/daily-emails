import { generateDailyBrief } from "@/lib/brief";
import { getEmailConfiguration } from "@/lib/email";
import { sendDailyEmails } from "@/lib/delivery";
import { loadPreviousBrief } from "@/lib/history";
import {
  saveMarketsBrief,
  toMarketsBrief,
} from "@/lib/markets-brief";
import { collectResearch } from "@/lib/research";
import { valueStanceFor } from "@/lib/valuation";
import { USAGE_WATCH_THRESHOLD } from "@/lib/config";
import { collectUsageReport, type UsageReport } from "@/lib/usage";

export const runtime = "nodejs";
export const maxDuration = 300;

// Next.js otherwise implements HEAD by invoking GET, which sends an email.
export function HEAD() {
  return new Response(null, { status: 405, headers: { Allow: "GET" } });
}

function isAuthorized(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    // Allow local/dev runs without CRON_SECRET; require it in production.
    return process.env.NODE_ENV !== "production";
  }

  const authHeader = request.headers.get("authorization");
  return authHeader === `Bearer ${cronSecret}`;
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Fail before fetching data or spending AI credits when delivery is unconfigured.
    getEmailConfiguration();
    // Day-over-day context is optional; a storage fault must not stop delivery.
    const previous = await loadPreviousBrief().catch((error) => {
      console.warn("daily-brief: previous-brief load failed", error);
      return null;
    });
    const research = await collectResearch(24);
    const brief = await generateDailyBrief(research, previous);
    // Hosted markets page payload — same best-effort rules as previous-brief.
    await saveMarketsBrief(toMarketsBrief(brief)).catch((error) => {
      console.warn("daily-brief: markets-brief save failed", error);
    });
    // Collect after the brief so AI Gateway balance includes today's spend.
    // Each provider already fails independently; this only guards an unexpected throw.
    const usage = await collectUsageReport().catch((error): UsageReport => {
      console.warn("daily-brief: usage collection failed", error);
      return { collectedAt: new Date().toISOString(), thresholdPercent: USAGE_WATCH_THRESHOLD, metrics: [], watch: [] };
    });
    const deliveries = await sendDailyEmails(brief, usage);
    const ok = Boolean(deliveries.brief.id && deliveries.operations.id);

    return Response.json({
      ok,
      ...(ok ? {} : { error: "One or more daily emails failed" }),
      // Keep emailId for callers using the original main-digest response.
      emailId: deliveries.brief.id,
      emailIds: { brief: deliveries.brief.id, operations: deliveries.operations.id },
      deliveries,
      model: brief.model,
      generatedAt: brief.generatedAt,
      hasPreviousBrief: brief.hasPreviousBrief,
      earningsCount: brief.earningsCalendar.length,
      tickerCounts: Object.fromEntries(
        Object.entries(research.tickers).map(([id, items]) => [id, items.length]),
      ),
      peopleCounts: Object.fromEntries(
        Object.entries(research.people).map(([id, items]) => [id, items.length]),
      ),
      earnings: brief.earningsCalendar.map((event) => ({
        tickerId: event.tickerId,
        previousDate: event.previousDate ?? null,
        nextDate: event.nextDate ?? null,
        nextConfirmed: event.nextConfirmed ?? null,
        nextTiming: event.nextTiming ?? null,
      })),
      earningsUnavailable: brief.earningsUnavailable ?? [],
      trendCounts: Object.fromEntries(
        Object.entries(research.trends).map(([id, items]) => [id, items.length]),
      ),
      crossRegionCount: brief.trends.crossRegion.length,
      redditCounts: Object.fromEntries(
        (brief.reddit ?? []).map((feed) => [feed.id, feed.posts.length]),
      ),
      siteCounts: Object.fromEntries(
        (brief.sites ?? []).map((site) => [
          site.propertyId || site.accountId,
          site.error ? "error" : site.metrics.activeUsers,
        ]),
      ),
      gcpBilling: brief.gcpBilling
        ? {
            range: `${brief.gcpBilling.startDate} – ${brief.gcpBilling.endDate}`,
            total: brief.gcpBilling.total,
            source: brief.gcpBilling.source,
            period: brief.gcpBilling.period,
            freshnessNote: brief.gcpBilling.freshnessNote ?? null,
            services: brief.gcpBilling.services.map((s) => ({
              name: s.name,
              cost: s.usageCost,
              calls: s.calls ?? null,
            })),
            apiUsageRange: brief.gcpBilling.apiUsageStartDate
              ? `${brief.gcpBilling.apiUsageStartDate} – ${brief.gcpBilling.apiUsageEndDate}`
              : null,
            error: brief.gcpBilling.error ?? null,
          }
        : null,
      sentiment: {
        valueDial: brief.sentiment?.valueDial ?? null,
        meters: (brief.sentiment?.meters ?? []).map((m) => ({
          id: m.id,
          value: m.value,
          band: m.band,
          error: m.error ?? null,
        })),
        tickerProxies: (brief.sentiment?.tickers ?? []).map((t) => ({
          tickerId: t.tickerId,
          score: t.score ?? null,
          band: t.band ?? null,
          stance: t.stance ?? null,
          error: t.error ?? null,
        })),
      },
      insiders: {
        windowLabel: brief.insiders?.windowLabel ?? null,
        buyCount: brief.insiders?.buyCount ?? 0,
        sellCount: brief.insiders?.sellCount ?? 0,
        clusters: brief.insiders?.clusters.length ?? 0,
        watchlist: brief.insiders?.watchlist.length ?? 0,
        error: brief.insiders?.error ?? null,
      },
      whales: {
        quarterLabel: brief.whales?.quarterLabel ?? null,
        filingsSoFar: brief.whales?.filingsSoFar ?? null,
        filingsTotal: brief.whales?.filingsTotal ?? null,
        clusteredBuys: brief.whales?.clusteredBuys.length ?? 0,
        notableBuys: brief.whales?.notableBuys.length ?? 0,
        error: brief.whales?.error ?? null,
      },
      valuation: (brief.valuation ?? []).map((row) => ({
        tickerId: row.tickerId,
        pe: row.pe ?? null,
        forwardPe: row.forwardPe ?? null,
        fcfYield: row.fcfYield ?? null,
        peg: row.peg ?? null,
        evEbitda: row.evEbitda ?? null,
        netDebtEbitda: row.netDebtEbitda ?? null,
        pe5yAvg: row.pe5yAvg ?? null,
        roic: row.roic ?? null,
        valueStance: valueStanceFor(row) ?? null,
        valueInvestorNote: row.valueInvestorNote ?? null,
        error: row.error ?? null,
      })),
      usage: {
        thresholdPercent: usage.thresholdPercent,
        watch: usage.watch.map((m) => ({
          id: m.id,
          label: m.label,
          percent: m.percent,
        })),
        metrics: usage.metrics.map((m) => ({
          id: m.id,
          label: m.label,
          percent: m.percent,
          available: m.available,
          detail: m.detail,
        })),
      },
    }, { status: ok ? 200 : 500 });
  } catch (error) {
    console.error("daily-brief failed", error);
    return Response.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 },
    );
  }
}
