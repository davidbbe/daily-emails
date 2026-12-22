import { createHash } from "node:crypto";
import {
  formatBounceRate,
  formatDeltaPercent,
  formatSessionDuration,
  percentChange,
  type SiteAnalytics,
} from "@/lib/analytics";
import { materialPersonItems, type DailyBrief } from "@/lib/brief";
import {
  getEmailFrom,
  getEmailTo,
  getMarketsPageUrl,
  PEOPLE,
} from "@/lib/config";
import { formatHumanDate, formatHumanDatesInText, formatTimeZoneAbbr } from "@/lib/dates";
import {
  formatCallCount,
  formatChangePercent,
  formatHeroChangePercent,
  formatSkuUsage,
  formatUsd,
  percentChange as billingPercentChange,
  TRAILING_BILLING_DAYS,
  type GcpBillingApiUsage,
  type GcpBillingReport,
} from "@/lib/gcp-billing";
import type { RedditSubFeed, RedditWindow } from "@/lib/reddit";
import { estimatedOverage, recordedRequests, type RapidApiUsageReport } from "@/lib/rapidapi-usage";
import { rapidApiChartAttachments, rapidApiChartId, RAPIDAPI_CHART_WIDTH, RAPIDAPI_CHART_HEIGHT, type InlineChartAttachment } from "@/lib/rapidapi-chart";
import { cumulativeBillingSeries, gcpBillingChartAttachments, GCP_COST_CHART_ID, GCP_COST_CHART_HEIGHT } from "@/lib/gcp-billing-chart";
import { COST_CHART_WIDTH } from "@/lib/cost-line-chart";
import { looksNonEnglish, type BriefTrendItem } from "@/lib/trends";
import {
  formatBytes,
  formatMetricLimit,
  formatMetricUsed,
  type BlobStorageReport,
  type UsageMetric,
  type UsageReport,
} from "@/lib/usage";

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Operational reports have their own email; no market or AI-generated content. */
export type OperationsReport = {
  generatedAt: string;
  sites: SiteAnalytics[];
  gcpBilling: GcpBillingReport | null;
  usage: UsageReport;
};

const ANALYTICS_UNAVAILABLE = "Google Analytics data is unavailable. Check the Google service account configuration and property access.";
const BILLING_UNAVAILABLE = "Cloud Billing data is unavailable. Check the Google service account and billing export configuration.";

function renderUnavailableSection(title: string, detail: string, reportsUrl?: string) {
  return `${sectionLabel(escapeHtml(title))}<tr><td style="padding:0 0 14px 0;">
    <div style="padding:16px 18px;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;color:#92400e;font-size:13px;line-height:1.5;">${escapeHtml(detail)}${reportsUrl ? `<br /><a href="${escapeHtml(reportsUrl)}" style="display:inline-block;padding:10px 0;font-size:12px;font-weight:700;color:#1a73e8;text-decoration:none;">Open report →</a>` : ""}</div>
  </td></tr>`;
}

/** One-line notice inside a digest section, so an outage never reads as a quiet day. */
function unavailableNotice(detail: string) {
  return `<tr><td style="padding:0 0 12px 0;">
    <div style="padding:11px 16px;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;color:#92400e;font-size:13px;line-height:1.5;">${escapeHtml(detail)}</div>
  </td></tr>`;
}

function peopleNotice(brief: DailyBrief) {
  const names = PEOPLE.filter((person) => brief.peopleUnavailable?.includes(person.id)).map((person) => person.name);
  if (names.length === 0) return "";
  if (names.length === PEOPLE.length) return "Speeches and announcements could not be checked today.";
  return `Could not be checked today: ${names.join(", ")}.`;
}

function redditNotice(feeds: RedditSubFeed[]) {
  const failed = feeds.filter((feed) => feed.unavailable);
  if (failed.length === 0) return "";
  if (failed.length === feeds.length) return "Reddit posts are unavailable today; the source could not be reached.";
  return `Unavailable today: ${failed.map((feed) => feed.label).join(", ")}.`;
}

const TRENDS_UNAVAILABLE = "Google Trends could not be reached today.";

function briefWindowLabel(brief: DailyBrief) {
  return `Past ${brief.windowHours} hours`;
}

const TREND_ACCENTS: Record<string, string> = {
  us: "#1d4ed8",
  thailand: "#c2410c",
};

function escapeHtml(value: string) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sectionDivider() {
  return `<tr>
    <td style="padding:18px 0 0 0;">
      <div style="height:1px;background:#e2e8f0;line-height:1px;font-size:1px;">&nbsp;</div>
    </td>
  </tr>`;
}

function sectionLabel(text: string, opts?: { first?: boolean }) {
  const topPad = opts?.first ? "2px" : "14px";
  return `${opts?.first ? "" : sectionDivider()}
  <tr>
    <td style="padding:${topPad} 2px 12px 2px;">
      <table role="presentation" cellpadding="0" cellspacing="0">
        <tr>
          <td style="width:4px;background:#0f766e;border-radius:999px;line-height:1px;font-size:1px;">&nbsp;</td>
          <td style="padding-left:10px;">
            <div style="font-size:12px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#334155;">${text}</div>
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
}

function postLinkLabel(sourceName?: string) {
  if (sourceName === "X") return "X post";
  if (sourceName === "Truth Social") return "Truth Social";
  return sourceName?.trim() || "Source";
}

function sourceLink(url?: string, name?: string) {
  const label = name?.trim() || "Source";
  if (!url) {
    if (!name?.trim()) return "";
    return ` <span style="color:#94a3b8;font-size:12px;font-weight:600;">${escapeHtml(label)}</span>`;
  }
  return ` <a href="${escapeHtml(url)}" style="color:#2563eb;text-decoration:none;font-size:12px;font-weight:600;">${escapeHtml(label)} →</a>`;
}

function trendDisplayTitle(item: BriefTrendItem) {
  const en = item.titleEn.trim();
  const original = item.title.trim();
  if (
    en &&
    original &&
    en.toLowerCase() !== original.toLowerCase() &&
    !looksNonEnglish(original)
  ) {
    return `${escapeHtml(en)} <span style="color:#94a3b8;font-weight:500;">(${escapeHtml(original)})</span>`;
  }
  return escapeHtml(en || original);
}

/** English headline, or a plain link label when the translation is missing. */
function trendHeadline(item: BriefTrendItem) {
  const headline = (item.newsTitleEn || item.newsTitle || "").trim();
  if (!looksNonEnglish(headline)) return headline;
  return item.newsUrl ? "Related story" : "";
}

function trendNewsLine(item: BriefTrendItem) {
  const headline = trendHeadline(item);
  if (!headline) return "";
  const source = item.newsSource ? `${escapeHtml(item.newsSource)} — ` : "";
  const text = `${source}${escapeHtml(headline)}`;
  if (item.newsUrl) {
    return `<a href="${escapeHtml(item.newsUrl)}" style="color:#2563eb;text-decoration:none;">${text}</a>`;
  }
  return text;
}

function trafficBadge(approxTraffic: string) {
  return `<span style="display:inline-block;margin-left:8px;font-size:11px;font-weight:700;letter-spacing:0.02em;color:#0f766e;background:#ecfdf5;border-radius:999px;padding:2px 8px;vertical-align:middle;">${escapeHtml(approxTraffic)}</span>`;
}

/** Trends with a description or headline explain themselves; bare search terms do not. */
export function splitTrendItems(items: BriefTrendItem[]) {
  const withContext: BriefTrendItem[] = [];
  const bare: BriefTrendItem[] = [];
  for (const item of items) {
    const hasContext = Boolean(item.descriptionEn?.trim() || trendHeadline(item));
    (hasContext ? withContext : bare).push(item);
  }
  return { withContext, bare };
}

function renderTrendRows(items: BriefTrendItem[]) {
  return items
    .map((item, index) => {
      const description = item.descriptionEn?.trim();
      const news = trendNewsLine(item);
      const border = index === 0 ? "" : "border-top:1px solid #f1f5f9;";
      return `<tr>
        <td style="padding:11px 0;${border}vertical-align:top;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td style="width:30px;vertical-align:top;font-size:12px;font-weight:800;color:#94a3b8;padding-top:2px;">${item.rank}</td>
              <td style="vertical-align:top;">
                <div style="font-size:15px;line-height:1.4;font-weight:700;color:#0f172a;">
                  ${trendDisplayTitle(item)}
                  ${trafficBadge(item.approxTraffic)}
                </div>
                ${description ? `<div style="margin-top:4px;font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(description)}</div>` : ""}
                ${news ? `<div style="margin-top:4px;font-size:13px;line-height:1.45;color:#64748b;">${news}</div>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
    })
    .join("");
}

function renderBareTrends(items: BriefTrendItem[], hasRows: boolean) {
  if (items.length === 0) return "";
  const list = items
    .map(
      (item) =>
        // Long searches may wrap, so they cannot push a phone screen wider.
        `<span${item.titleEn.length + item.title.length > 60 ? "" : ` style="white-space:nowrap;"`}><span style="color:#94a3b8;font-weight:700;">${item.rank}</span>&nbsp;${trendDisplayTitle(item)}${/\d/.test(item.approxTraffic) ? `&nbsp;<span style="font-size:11px;font-weight:700;color:#0f766e;">${escapeHtml(item.approxTraffic)}</span>` : ""}</span>`,
    )
    .join(`<span style="color:#cbd5e1;"> &nbsp;·&nbsp; </span>`);
  return `<tr>
    <td style="padding:${hasRows ? "11px 0 2px" : "4px 0 2px"};${hasRows ? "border-top:1px solid #f1f5f9;" : ""}font-size:13px;line-height:1.9;color:#334155;">
      <span style="font-size:11px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#64748b;">${hasRows ? "Also trending" : "Trending"}</span>&nbsp;&nbsp;${list}
    </td>
  </tr>`;
}

function renderFullTrendSection(region: {
  id: string;
  label: string;
  items: BriefTrendItem[];
}) {
  const accent = TREND_ACCENTS[region.id] ?? "#475569";
  const { withContext, bare } = splitTrendItems(region.items);
  const body =
    region.items.length === 0
      ? `<tr><td style="padding:8px 0;font-size:14px;color:#94a3b8;font-style:italic;">Trends unavailable today.</td></tr>`
      : `${renderTrendRows(withContext)}${renderBareTrends(bare, withContext.length > 0)}`;
  return `
      <tr>
        <td style="padding:0 0 12px 0;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #dbe3ec;border-radius:14px;">
            <tr>
              <td style="padding:12px 18px 4px 18px;">
                <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${accent};margin-right:8px;vertical-align:middle;"></span>
                <span style="font-size:14px;font-weight:800;color:#0f172a;vertical-align:middle;">${escapeHtml(region.label)}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:2px 18px 10px 18px;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${body}</table>
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
}

function percentColor(percent: number, available: boolean) {
  if (!available) return "#94a3b8";
  if (percent >= 90) return "#b42318";
  if (percent >= 70) return "#b45309";
  if (percent >= 50) return "#a16207";
  return "#047857";
}

function redditWindowLabel(window: RedditWindow) {
  if (window === "day") return "Top · day";
  if (window === "week") return "Top · week";
  return "Hot";
}

/** Email shows the top image posts in one row and a few text-only titles per subreddit. */
export const REDDIT_EMAIL_IMAGES = 3;
export const REDDIT_EMAIL_TEXT_POSTS = 3;
/** Intrinsic size hint; CSS `width:100%` scales thumbs to fill each cell. */
const REDDIT_THUMB_ATTR_SIZE = 240;
/** Fixed tile height crops tall photos so each row lines up; landscape images sit on a neutral fill. */
const REDDIT_TILE_HEIGHT = 190;

function renderRedditImageCell(post: RedditSubFeed["posts"][number] | undefined) {
  if (!post?.thumbnail) {
    return `<td width="33.33%" style="width:33.33%;padding:4px;"></td>`;
  }
  return `<td width="33.33%" style="width:33.33%;padding:4px;vertical-align:top;">
      <a href="${escapeHtml(post.permalink)}" style="text-decoration:none;"><div class="reddit-tile" style="height:${REDDIT_TILE_HEIGHT}px;overflow:hidden;border-radius:10px;background:#f1f5f9;"><img src="${escapeHtml(post.thumbnail)}" width="${REDDIT_THUMB_ATTR_SIZE}" height="${REDDIT_THUMB_ATTR_SIZE}" alt="" style="display:block;width:100%;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;" /></div></a>
      <a href="${escapeHtml(post.permalink)}" style="display:block;padding:6px 2px 0 2px;font-size:12px;line-height:16px;font-weight:600;color:#0f172a;text-decoration:none;overflow-wrap:break-word;">${escapeHtml(post.title)}</a>
    </td>`;
}

function renderRedditSubCard(feed: RedditSubFeed) {
  const images = feed.posts.filter((post) => post.thumbnail).slice(0, REDDIT_EMAIL_IMAGES);
  const texts = feed.posts.filter((post) => !post.thumbnail).slice(0, REDDIT_EMAIL_TEXT_POSTS);
  const imageRow = images.length
    ? `<tr><td style="padding:2px 10px 6px 10px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;"><tr>
          ${Array.from({ length: REDDIT_EMAIL_IMAGES }, (_, i) => renderRedditImageCell(images[i])).join("")}
        </tr></table>
      </td></tr>`
    : "";
  const textRows = texts
    .map(
      (post, index) => `<tr><td style="padding:${index === 0 && images.length ? "8px" : "6px"} 16px 6px 16px;${index === 0 && images.length ? "border-top:1px solid #f1f5f9;" : ""}">
        <a href="${escapeHtml(post.permalink)}" style="font-size:14px;line-height:1.45;font-weight:600;color:#0f172a;text-decoration:none;overflow-wrap:break-word;">${escapeHtml(post.title)}</a>
      </td></tr>`,
    )
    .join("");
  const empty =
    !imageRow && !textRows
      ? `<tr><td style="padding:6px 16px 10px;font-size:13px;color:#94a3b8;font-style:italic;">No posts available.</td></tr>`
      : "";
  return `<tr>
    <td style="padding:0 0 12px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #dbe3ec;border-radius:14px;">
        <tr>
          <td style="padding:12px 16px 6px 16px;">
            <a href="https://www.reddit.com/${escapeHtml(feed.label)}/top/?t=${feed.window === "week" ? "week" : "day"}" style="font-size:14px;font-weight:800;color:#0f172a;text-decoration:none;">${escapeHtml(feed.label)}</a>
            <span style="margin-left:6px;font-size:12px;color:#94a3b8;">${escapeHtml(redditWindowLabel(feed.window))}</span>
          </td>
        </tr>
        ${imageRow}${textRows}${empty}
        <tr><td style="height:6px;line-height:6px;font-size:1px;">&nbsp;</td></tr>
      </table>
    </td>
  </tr>`;
}

function renderRedditSection(feeds: RedditSubFeed[]) {
  const notice = redditNotice(feeds);
  return (
    feeds.filter((feed) => feed.posts.length > 0).map(renderRedditSubCard).join("") +
    (notice ? unavailableNotice(notice) : "")
  );
}

function deltaColor(delta: number | null) {
  if (delta === null || delta === 0) return "#94a3b8";
  return delta > 0 ? "#047857" : "#b42318";
}

function formatCount(n: number) {
  return Math.round(n).toLocaleString("en-US");
}

function shortWeekday(isoDate: string) {
  const d = new Date(`${isoDate}T12:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}

function siteAccent(label: string) {
  const accents = [
    { strong: "#0d9488", soft: "#99f6e4", chip: "#f0fdfa" },
    { strong: "#2563eb", soft: "#bfdbfe", chip: "#eff6ff" },
    { strong: "#7c3aed", soft: "#ddd6fe", chip: "#f5f3ff" },
    { strong: "#c2410c", soft: "#fdba74", chip: "#fff7ed" },
    { strong: "#0891b2", soft: "#a5f3fc", chip: "#ecfeff" },
  ] as const;
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash + label.charCodeAt(i) * (i + 1)) % accents.length;
  }
  return accents[hash] ?? accents[0];
}

/** 7 tiny bars (HTML tables, no images); the latest day is solid. */
function renderSparkline(series: SiteAnalytics["dailySeries"], accent: ReturnType<typeof siteAccent>) {
  const points = series ?? [];
  if (points.length < 2) return "";
  const max = Math.max(...points.map((p) => p.activeUsers), 1);
  const barMax = 24;
  const cells = points
    .map((point, index) => {
      const height = Math.max(2, Math.round((point.activeUsers / max) * barMax));
      const color = index === points.length - 1 ? accent.strong : accent.soft;
      return `<td valign="bottom" height="${barMax}" style="width:7px;height:${barMax}px;padding:0 1px;vertical-align:bottom;font-size:1px;line-height:1px;"><div style="width:7px;height:${height}px;background:${color};border-radius:2px;font-size:1px;line-height:1px;">&nbsp;</div></td>`;
    })
    .join("");
  const first = shortWeekday(points[0].date);
  const last = shortWeekday(points[points.length - 1].date);
  return `<table role="presentation" cellpadding="0" cellspacing="0" align="right" style="border-collapse:collapse;"><tr>${cells}</tr>
    <tr><td colspan="${points.length}" style="padding-top:3px;font-size:9px;line-height:1;color:#94a3b8;text-align:center;white-space:nowrap;">${escapeHtml(first)}–${escapeHtml(last)} users</td></tr></table>`;
}

function renderSiteKpi(label: string, value: number, delta: number | null) {
  return `<td width="33.33%" style="width:33.33%;padding:6px 0 0 0;vertical-align:top;">
    <div style="font-size:10px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:#94a3b8;">${escapeHtml(label)}</div>
    <div style="margin-top:2px;white-space:nowrap;"><span style="font-size:18px;font-weight:800;color:#0f172a;">${escapeHtml(formatCount(value))}</span><span style="margin-left:5px;font-size:12px;font-weight:700;color:${deltaColor(delta)};">${escapeHtml(formatDeltaPercent(delta))}</span></div>
  </td>`;
}

function renderSiteRow(site: SiteAnalytics, first: boolean) {
  const accent = siteAccent(site.label);
  const border = first ? "" : "border-top:1px solid #eef2f6;";
  if (site.error) {
    return `<tr><td style="padding:14px 18px;${border}">
      <div style="font-size:15px;font-weight:800;color:#0f172a;">${escapeHtml(site.label)}</div>
      <div style="margin-top:6px;font-size:13px;line-height:1.45;color:#b45309;">${escapeHtml(site.error)}</div>
    </td></tr>`;
  }
  const mtd = site.monthToDate;
  const dateLabel = `${formatHumanDate(site.date, { withTime: false })} ${formatTimeZoneAbbr(site.timeZone || "UTC", site.date)}`;
  return `<tr><td style="padding:14px 18px;${border}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td style="vertical-align:top;">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${accent.strong};margin-right:7px;vertical-align:middle;"></span><span style="font-size:15px;font-weight:800;color:#0f172a;vertical-align:middle;">${escapeHtml(site.label)}</span>
          <div style="margin-top:2px;padding-left:15px;font-size:11px;color:#94a3b8;">Yesterday · ${escapeHtml(dateLabel)} · vs prior day</div>
        </td>
        <td style="vertical-align:top;text-align:right;">${renderSparkline(site.dailySeries ?? [], accent)}</td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;">
      <tr>
        ${renderSiteKpi("Users", site.metrics.activeUsers, percentChange(site.metrics.activeUsers, site.previous.activeUsers))}
        ${renderSiteKpi("Sessions", site.metrics.sessions, percentChange(site.metrics.sessions, site.previous.sessions))}
        ${renderSiteKpi("Views", site.metrics.screenPageViews, percentChange(site.metrics.screenPageViews, site.previous.screenPageViews))}
      </tr>
    </table>
    <div style="margin-top:8px;font-size:12px;line-height:1.5;color:#64748b;">
      Bounce ${escapeHtml(formatBounceRate(site.metrics.bounceRate))} · Avg ${escapeHtml(formatSessionDuration(site.metrics.averageSessionDuration))}
      <span style="color:#cbd5e1;"> | </span>
      Month to date: <strong style="color:#334155;">${escapeHtml(formatCount(mtd.activeUsers))}</strong> users · ${escapeHtml(formatCount(mtd.sessions))} sessions · ${escapeHtml(formatCount(mtd.screenPageViews))} views
    </div>
  </td></tr>`;
}

/** Combined users yesterday vs the prior day across reporting sites. */
export function siteTotals(sites: SiteAnalytics[]) {
  const ok = sites.filter((site) => !site.error);
  const users = ok.reduce((sum, site) => sum + site.metrics.activeUsers, 0);
  const previous = ok.reduce((sum, site) => sum + site.previous.activeUsers, 0);
  return { reporting: ok.length, users, delta: ok.length ? percentChange(users, previous) : null };
}

function renderSitesSection(sites: SiteAnalytics[]) {
  if (sites.length === 0) return "";
  return `${sectionLabel("Google Analytics")}
    <tr>
      <td style="padding:0 0 12px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #dbe3ec;border-radius:14px;">
          ${sites.map((site, index) => renderSiteRow(site, index === 0)).join("")}
        </table>
      </td>
    </tr>`;
}

function formatBillingRange(startDate: string, endDate: string) {
  const start = new Date(`${startDate}T12:00:00.000Z`);
  const end = new Date(`${endDate}T12:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return `${startDate} – ${endDate}`;
  }
  const sameMonth =
    start.getUTCMonth() === end.getUTCMonth() &&
    start.getUTCFullYear() === end.getUTCFullYear();
  if (sameMonth) {
    return `${start.getUTCDate()} – ${formatHumanDate(endDate, { withTime: false })}`;
  }
  return `${formatHumanDate(startDate, { withTime: false })} – ${formatHumanDate(endDate, { withTime: false })}`;
}

function billingChangeColor(delta: number | null) {
  if (delta === null) return "#b45309";
  if (delta > 0) return "#b42318";
  if (delta < 0) return "#047857";
  return "#64748b";
}

function serviceMarker(service: { color: string; marker: "circle" | "square" }) {
  const radius = service.marker === "circle" ? "999px" : "2px";
  return `<span style="display:inline-block;width:10px;height:10px;border-radius:${radius};background:${service.color};vertical-align:middle;margin-right:8px;"></span>`;
}

function renderGcpBillingChart(report: GcpBillingReport, source: string | null = 'cid:' + GCP_COST_CHART_ID) {
  if (!report.days?.length) return '<div style="font-size:13px;color:#64748b;">No daily cost data.</div>';
  const points = cumulativeBillingSeries(report);
  const last = points.at(-1);
  const image = source ? `<img src="${escapeHtml(source)}" width="${COST_CHART_WIDTH}" height="${GCP_COST_CHART_HEIGHT}" alt="Cumulative reported net cost: ${last ? formatUsd(last.cost) : 'unavailable'}. Days on horizontal axis; daily request-based billed events shown as bars." style="display:block;width:100%;max-width:100%;height:auto;border:0;" />` : '<div style="padding:12px 0;font-size:12px;color:#64748b;">Cost chart unavailable.</div>';
  return `<div style="font-size:14px;font-weight:700;color:#0f172a;padding-bottom:8px;">Cumulative net cost · USD</div>${image}<div style="padding-top:6px;font-size:11px;color:#64748b;">Bars: request-based billed events · Token usage excluded</div>${points.length < report.days.length || points.slice(1).some(p => p.startsSegment) ? '<div style="padding-top:6px;font-size:11px;color:#64748b;">Reported dates only · Missing dates are gaps.</div>' : ''}`;
}

function renderGcpBillingServices(report: GcpBillingReport) {
  if ((report.services ?? []).length === 0) return `<div style="font-size:13px;color:#64748b;">No net service charges in the exported rows.</div>`;
  const rows = report.services.map(service => {
    const delta = billingPercentChange(service.usageCost, service.previousCost);
    const comparison = report.comparisonAvailable === false ? "Comparison unavailable" : `${formatChangePercent(delta)} vs prior period`;
    return `<tr>
      <td style="padding:12px 8px 12px 0;border-bottom:1px solid #e2e8f0;vertical-align:top;">
        <div style="font-size:14px;font-weight:600;color:#0f172a;">${serviceMarker(service)}${escapeHtml(service.name)}</div>
        ${service.projectHint ? `<div style="padding-top:3px;font-size:12px;line-height:1.4;color:#64748b;">Largest contributor: ${escapeHtml(service.projectHint)}</div>` : ""}
      </td>
      <td style="padding:12px 0;border-bottom:1px solid #e2e8f0;text-align:right;vertical-align:top;">
        <div style="font-size:16px;font-weight:700;color:#0f172a;white-space:nowrap;">${formatUsd(service.usageCost)}</div>
        <div style="padding-top:3px;font-size:12px;line-height:1.4;color:${report.comparisonAvailable === false ? "#64748b" : billingChangeColor(delta)};">${escapeHtml(comparison)}</div>
      </td>
    </tr>`;
  }).join("");
  return `<div style="font-size:14px;font-weight:700;color:#0f172a;padding-top:12px;">Net cost by service</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`;
}

function renderGcpBillingApiCalls(report: GcpBillingReport) {
  const groups = (report.apiUsage ?? []).filter(
    (group) => group.skus.length > 0,
  );
  if (groups.length === 0) return "";

  const body = groups
    .map((group) => renderGcpBillingApiCallGroup(group))
    .join("");
  const range = formatBillingRange(
    report.apiUsageStartDate,
    report.apiUsageEndDate,
  );

  return `<div style="margin-top:4px;padding-top:12px;border-top:1px solid #e2e8f0;">
    <div style="padding:0 0 2px 0;font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:#94a3b8;">Billed usage this month</div>
    <div style="padding:0 0 8px 0;font-size:12px;line-height:1.45;color:#64748b;">
      ${escapeHtml(range)} · from the 1st, including $0 usage. SKU quantities include free usage and can differ from request counts. Free-event allowances shown are standard pricing references; account pricing can differ.
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${body}
    </table>
  </div>`;
}

function skuQuantityColor(quantity: number, freeMonthly: number | undefined, isFirst: boolean) {
  if (freeMonthly != null && quantity > freeMonthly) return "#b42318";
  return isFirst ? "#0f172a" : "#334155";
}

function renderGcpBillingApiCallGroup(group: GcpBillingApiUsage) {
  const total =
    group.calls != null && group.calls > 0
      ? `${formatCallCount(group.calls)} billed events`
      : "";
  const skuRows = group.skus
    .map((sku, index) => {
      const color = skuQuantityColor(sku.quantity, sku.freeMonthly, index === 0);
      return `<tr>
        <td style="padding:5px 8px 5px 18px;border-bottom:1px solid #f8fafc;font-size:13px;line-height:1.35;color:#334155;">${escapeHtml(sku.name)}</td>
        <td style="padding:5px 0;border-bottom:1px solid #f8fafc;text-align:right;white-space:nowrap;font-size:13px;font-weight:600;color:${color};">${escapeHtml(formatSkuUsage(sku.quantity, sku.unit, sku.freeMonthly))}</td>
      </tr>`;
    })
    .join("");

  return `<tr>
      <td style="padding:12px 8px 4px 0;font-size:14px;font-weight:600;color:#0f172a;vertical-align:bottom;">${serviceMarker(group)}${escapeHtml(group.name)}</td>
      <td style="padding:12px 0 4px 0;text-align:right;white-space:nowrap;font-size:12px;font-weight:600;color:#64748b;vertical-align:bottom;">${escapeHtml(total)}</td>
    </tr>
    ${skuRows}`;
}

function renderGcpBillingSection(report: GcpBillingReport | null | undefined, chartSource?: string | null) {
  if (!report) return "";
  try {
    return renderGcpBillingSectionInner(report, chartSource);
  } catch (error) {
    console.warn("gcp-billing: email section failed", error);
    return renderUnavailableSection("Google Cloud Billing", BILLING_UNAVAILABLE, report.reportsUrl);
  }
}

function renderGcpBillingSectionInner(report: GcpBillingReport, chartSource?: string | null) {

  if (report.error) {
    return `${sectionLabel("Google Cloud Billing")}
    <tr>
      <td style="padding:0 0 14px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="height:4px;background:#4285f4;line-height:1px;font-size:1px;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:16px 18px;">
              <div style="font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(report.accountLabel)}</div>
              <div style="margin-top:8px;font-size:13px;line-height:1.45;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:10px 12px;">${escapeHtml(report.error)}</div>
              <a href="${escapeHtml(report.reportsUrl)}" style="display:inline-block;padding:10px 0;font-size:12px;font-weight:700;color:#1a73e8;text-decoration:none;">Open report →</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
  }

  const delta = report.comparisonAvailable === false ? null : billingPercentChange(report.total, report.previousTotal);
  const deltaColorValue = billingChangeColor(delta);
  const deltaAbs =
    report.previousTotal > 0 ? formatUsd(report.total - report.previousTotal) : "";
  const range = formatBillingRange(report.startDate, report.endDate);
  const previousRange = formatBillingRange(
    report.previousStartDate,
    report.previousEndDate,
  );
  const heroChange =
    report.comparisonAvailable === false ? "Comparison unavailable" : delta === null
      ? "New"
      : `${formatHeroChangePercent(delta)}${deltaAbs ? ` (${delta > 0 ? "+" : ""}${deltaAbs})` : ""}`;

  const intro =
    report.period === "latest_month"
      ? `Latest available month for ${escapeHtml(report.accountLabel)}, grouped by service (same days prior month). Billed usage is counted from the 1st of this month.`
      : report.period === "trailing"
        ? `Last ${TRAILING_BILLING_DAYS} days for ${escapeHtml(report.accountLabel)}, grouped by service (prior ${TRAILING_BILLING_DAYS} days). Billed usage is counted from the 1st of this month.`
        : `Month to date for ${escapeHtml(report.accountLabel)}, grouped by service (same days last month).`;

  return `${sectionLabel("Google Cloud Billing")}
    <tr>
      <td style="padding:0 4px 12px 4px;">
        <div style="font-size:13px;line-height:1.5;color:#64748b;">
          ${intro}
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:0 0 14px 0;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="height:4px;background:#4285f4;line-height:1px;font-size:1px;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:16px 18px 8px 18px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <div style="font-size:17px;font-weight:700;color:#0f172a;">${escapeHtml(report.accountLabel)}</div>
                    <div style="margin-top:3px;font-size:12px;color:#64748b;">${escapeHtml(range)} · UTC</div>
                  </td>
                  <td style="vertical-align:middle;text-align:right;">
                    <a href="${escapeHtml(report.reportsUrl)}" style="display:inline-block;font-size:12px;font-weight:700;color:#1a73e8;text-decoration:none;">Open report →</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 18px 4px 18px;">
              <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;padding-bottom:5px;">Net cost after credits · USD</div>
              <div style="font-size:32px;line-height:1.1;font-weight:750;letter-spacing:-0.03em;color:#0f172a;">${formatUsd(report.total)}</div>
              <div style="margin-top:8px;font-size:14px;font-weight:700;color:${deltaColorValue};">
                ${escapeHtml(heroChange)}
                <span style="margin-left:6px;font-size:12px;font-weight:600;color:#64748b;">vs ${escapeHtml(previousRange)}</span>
              </div>
              ${
                report.freshnessNote
                  ? `<div style="margin-top:8px;font-size:12px;line-height:1.45;color:#64748b;">${escapeHtml(formatHumanDatesInText(report.freshnessNote))}</div>`
                  : ""
              }
            </td>
          </tr>
          ${
            report.insight
              ? `<tr>
            <td style="padding:10px 18px 4px 18px;">
              <div style="font-size:13px;line-height:1.5;color:#334155;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 12px;">
                ${escapeHtml(report.insight)}
              </div>
            </td>
          </tr>`
              : ""
          }
          <tr>
            <td style="padding:14px 14px 8px 14px;">
              ${renderGcpBillingChart(report, chartSource)}
            </td>
          </tr>
          <tr>
            <td style="padding:8px 18px 16px 18px;">
              ${renderGcpBillingServices(report)}
              ${renderGcpBillingApiCalls(report)}
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

function usageWatchSummary(usage: UsageReport) {
  if (usage.metrics.length === 0) return "Usage readings are unavailable.";
  if (usage.metrics.some(m => m.id === "ai-gateway" && m.limitBasis === "snapshot")) {
    return `No available quota or budget readings are at or above ${usage.thresholdPercent}%. AI Gateway rolling 30-day budget usage is unavailable${usage.metrics.some(m => m.limitBasis === "unknown") ? "; some caps are unverified" : ""}${usage.metrics.some(m => !m.available) ? "; some other readings are also unavailable" : ""}.`;
  }
  if (usage.metrics.some((m) => m.limitBasis === "unknown")) {
    return `No verified quota or budget readings are at or above ${usage.thresholdPercent}%. Some caps are unverified${usage.metrics.some(m => !m.available) ? " and some readings are unavailable" : ""}.`;
  }
  return usage.metrics.some((m) => !m.available)
    ? `No available quota readings are at or above ${usage.thresholdPercent}%. Some usage readings are unavailable.`
    : `All tracked quotas with a cap are under ${usage.thresholdPercent}% of their limits.`;
}

/**
 * One short line for a quota alert: the amounts, the period, and when a cached reading was
 * taken. The full reporting window stays in the plain-text usage sections.
 */
export function usageWatchDetail(m: UsageMetric) {
  const notes = formatHumanDatesInText(m.detail).split(/ · |; /);
  // "1,362 / 2,000 ops" rather than naming the unit twice.
  const used = m.unit === "USD" || m.unit === "bytes" ? formatMetricUsed(m) : m.used.toLocaleString("en-US");
  return [
    `${used} / ${formatMetricLimit(m)}${m.limitBasis === "budget" ? " budget" : ""}`,
    notes.some((note) => /^rolling last 30 days/i.test(note)) ? "last 30 days" : "",
    ...notes.filter((note) => /^(?:resets |cached |from last successful sync|live refresh failed)/i.test(note)),
  ].filter(Boolean).join(" · ");
}

function renderUsageWatch(usage: UsageReport) {
  if (usage.watch.length === 0) {
    const incomplete = usage.metrics.length === 0 || usage.metrics.some((m) => !m.available || m.limitBasis === "unknown" || m.id === "ai-gateway" && m.limitBasis === "snapshot");
    const color = incomplete ? "#92400e" : "#047857";
    const background = incomplete ? "#fffbeb" : "#ecfdf5";
    const border = incomplete ? "#fde68a" : "#a7f3d0";
    return `<tr>
      <td style="padding:0 0 14px 0;">
        <div style="font-size:14px;line-height:1.5;color:${color};background:${background};border:1px solid ${border};border-radius:12px;padding:14px 16px;">
          ${escapeHtml(usageWatchSummary(usage))}
        </div>
      </td>
    </tr>`;
  }

  const rows = usage.watch
    .map((m) => {
      const color = percentColor(m.percent, true);
      return `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;vertical-align:top;">
          <div style="font-size:14px;font-weight:600;color:#0f172a;">${escapeHtml(m.label)}</div>
          <div style="margin-top:2px;font-size:13px;color:#475569;">${escapeHtml(usageWatchDetail(m))}</div>
        </td>
        <td style="padding:8px 0;border-bottom:1px solid #f1f5f9;vertical-align:top;text-align:right;white-space:nowrap;">
          <span style="font-size:16px;font-weight:700;color:${color};">${m.percent}%</span>
        </td>
      </tr>`;
    })
    .join("");

  return `<tr>
    <td style="padding:0 0 14px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fffbeb;border:1px solid #fcd34d;border-radius:14px;overflow:hidden;">
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #fde68a;">
            <span style="font-size:15px;font-weight:700;color:#92400e;">Usage watch</span>
            <span style="margin-left:8px;font-size:12px;color:#b45309;">≥ ${usage.thresholdPercent}% of limit</span>
          </td>
        </tr>
        <tr>
          <td style="padding:4px 16px 8px 16px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
}

function renderUsageRow(m: UsageMetric) {
  const isSnapshot = m.limitBasis === "snapshot";
  const color = m.limitBasis === "unknown" || isSnapshot ? "#64748b" : percentColor(m.percent, m.available);
  const pct = !m.available ? "—" : isSnapshot ? "Snapshot only" : m.limitBasis === "unknown" ? "Cap unverified" : m.limit == null ? "No cap" : `${m.percent}%${m.limitBasis === "budget" ? " of budget" : ""}`;
  const usedLimit = m.available
    ? m.limitBasis === "unknown" || isSnapshot ? formatMetricUsed(m) : `${formatMetricUsed(m)} / ${formatMetricLimit(m)}`
    : "n/a";
  const fill = Math.min(100, Math.max(0, m.percent));
  const progress = m.available && m.limit != null
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;background:#e2e8f0;border-radius:4px;"><tr>${fill > 0 ? `<td width="${fill}%" style="height:5px;background:${color};border-radius:4px;font-size:1px;line-height:1px;">&nbsp;</td>` : ""}${fill < 100 ? `<td width="${100 - fill}%" style="height:5px;font-size:1px;line-height:1px;">&nbsp;</td>` : ""}</tr></table>`
    : "";
  return `<tr>
    <td class="usage-label" style="padding:12px 0;border-bottom:1px solid #f1f5f9;vertical-align:top;">
      <div style="font-size:14px;font-weight:600;color:#0f172a;">${escapeHtml(m.label)}${m.source === "cached" ? ` <span style="font-size:11px;color:#92400e;">CACHED</span>` : ""}</div>
      <div style="margin-top:2px;font-size:12px;line-height:1.45;color:#64748b;">${escapeHtml(formatHumanDatesInText(m.detail))}</div>
      ${progress}
    </td>
    <td class="usage-value" style="padding:12px 0 12px 12px;border-bottom:1px solid #f1f5f9;vertical-align:top;text-align:right;white-space:nowrap;">
      <div style="font-size:13px;font-weight:600;color:#334155;">${escapeHtml(usedLimit)}</div>
      <div style="margin-top:2px;font-size:15px;font-weight:700;color:${color};">${pct}</div>
    </td>
  </tr>`;
}

function isResendUsageMetric(m: UsageMetric) {
  return m.id.startsWith("resend-");
}

function splitUsageMetrics(metrics: UsageMetric[]) {
  const vercel: UsageMetric[] = [];
  const resend: UsageMetric[] = [];
  for (const m of metrics) {
    if (m.id === "rapidapi-unogs-daily" || m.id === "blob-storage") continue;
    if (isResendUsageMetric(m)) resend.push(m);
    else vercel.push(m);
  }
  return { vercel, resend };
}

function renderUsageBrandHeader(opts: {
  logoHtml: string;
  title?: string;
  subtitle?: string;
}) {
  const title = opts.title
    ? `<span style="font-size:15px;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">${opts.title}</span>`
    : "";
  const subtitle = opts.subtitle
    ? `<span style="margin-left:8px;font-size:12px;color:#94a3b8;">${opts.subtitle}</span>`
    : "";
  return `<table role="presentation" cellpadding="0" cellspacing="0">
    <tr>
      <td style="padding:0 10px 0 0;vertical-align:middle;">${opts.logoHtml}</td>
      <td style="vertical-align:middle;">${title}${subtitle}</td>
    </tr>
  </table>`;
}

function renderUsageTable(opts: {
  headerHtml: string;
  metrics: UsageMetric[];
  rowsHtml?: string;
}) {
  if (opts.metrics.length === 0 && opts.rowsHtml == null) return "";
  const rows = opts.rowsHtml ?? opts.metrics.map(renderUsageRow).join("");
  return `<tr>
    <td style="padding:0 0 14px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #e2e8f0;">
            ${opts.headerHtml}
          </td>
        </tr>
        <tr>
          <td style="padding:4px 16px 8px 16px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
          </td>
        </tr>
      </table>
    </td>
  </tr>`;
}

function renderPlatformUsageTable(metrics: UsageMetric[], logoHtml: string) {
  const live = metrics.filter(m => m.id !== "ai-gateway" && m.available && m.source !== "cached");
  const parts = (m: UsageMetric) => formatHumanDatesInText(m.detail).split(/ · |; /);
  const hobby = live.some(m => parts(m).includes("Hobby included allowance"));
  const notes = [
    hobby ? "Hosting limits are Hobby allowances." : "",
    metrics.some(m => m.id === "fast-data-transfer") ? "Fast transfer: CDN only." : "",
    metrics.some(m => m.id === "blob-team-storage") ? "Storage: rolling team average; dashboard Latest may differ." : "",
  ].filter(Boolean).join(" ");
  const rows = metrics.map(m => {
    const unknown = m.limitBasis === "unknown";
    const snapshot = m.limitBasis === "snapshot";
    const status = !m.available ? "Unavailable" : snapshot ? "Snapshot only" : unknown ? "Cap unverified" : m.limit == null ? "No cap" : `${m.percent}%${m.limitBasis === "budget" ? " of budget" : ""}`;
    const amount = (value: number, formatted: string) => m.unit === "bytes" || m.unit === "USD" ? formatted : formatCount(value);
    const used = amount(m.used, formatMetricUsed(m));
    const limit = m.limit == null ? "" : amount(m.limit, formatMetricLimit(m));
    const value = !m.available ? "—" : unknown || snapshot || m.limit == null ? used : `${used} / ${limit}`;
    // Gateway uses only the metric row; full diagnostics remain in plain text.
    // Keep dated cache/error context for the other platform meters.
    const detail = m.id === "ai-gateway" ? "" : !m.available || m.source === "cached" || snapshot ? formatHumanDatesInText(m.detail) : parts(m).filter(p =>
      !/^\d.*UTC.*[–—].*UTC$/.test(p) &&
      !/^rolling last 30 days|^all (projects|stores|team stores)|^queried /i.test(p) &&
      p !== "Hobby included allowance" &&
      !/^(CDN transfer only|origin transfer not included|provider average over this rolling window|dashboard Latest value may differ)$/.test(p)
    ).join(" · ");
    return `<tr>
      <td style="padding:8px 6px 8px 0;border-bottom:1px solid #f1f5f9;font-size:12px;line-height:17px;font-weight:600;color:#0f172a;vertical-align:top;">${escapeHtml(m.label)}${m.source === "cached" ? ' <span style="font-size:10px;color:#92400e;">CACHED</span>' : ""}</td>
      <td style="padding:8px 6px;border-bottom:1px solid #f1f5f9;text-align:right;font-size:12px;line-height:17px;color:#334155;vertical-align:top;">${escapeHtml(value)}</td>
      <td style="padding:8px 0 8px 6px;border-bottom:1px solid #f1f5f9;text-align:right;font-size:12px;line-height:17px;font-weight:700;color:${unknown || snapshot ? "#64748b" : percentColor(m.percent, m.available)};vertical-align:top;">${escapeHtml(status)}</td>
    </tr>${detail ? `<tr><td colspan="3" style="padding:0 0 8px;font-size:11px;line-height:15px;color:#64748b;">${escapeHtml(detail)}</td></tr>` : ""}`;
  }).join("");
  const heading = `<tr>
    <th scope="col" width="42%" style="padding:6px 6px 6px 0;text-align:left;font-size:10px;color:#64748b;">Metric</th>
    <th scope="col" width="43%" style="padding:6px;text-align:right;font-size:10px;color:#64748b;">Used / limit</th>
    <th scope="col" width="15%" style="padding:6px 0 6px 6px;text-align:right;font-size:10px;color:#64748b;">Usage</th>
  </tr>`;
  return renderUsageTable({
    headerHtml: `${renderUsageBrandHeader({logoHtml, title: "Vercel platform"})}
      <div style="margin-top:5px;font-size:11px;line-height:16px;color:#64748b;">Vercel usage: rolling 30-day window.</div>`,
    metrics,
    rowsHtml: `${heading}${rows}${notes ? `<tr><td colspan="3" style="padding:8px 0 2px;font-size:10px;line-height:15px;color:#64748b;">${escapeHtml(notes)}</td></tr>` : ""}`,
  });
}

function blobStorageContent(report: BlobStorageReport, metrics: UsageMetric[]) {
  const bytes = formatBytes;
  const average = metrics.find(m => m.id === "blob-team-storage");
  const hobbyConfirmed = average?.limitBasis === "provider" && average.limit === 1_000_000_000;
  const allowanceLabel = hobbyConfirmed ? "Hobby allowance" : "Hobby reference";
  const text: string[] = [];
  if (!report.available) {
    text.push(report.detail, `${allowanceLabel}: 1 GB (monthly average)`);
    return { text, html: `<tr><td colspan="2" style="padding:12px 0;font-size:12px;line-height:18px;color:#64748b;">${text.map(escapeHtml).join("<br />")}</td></tr>` };
  }
  const total = report.totalBytes == null ? "Unavailable" : bytes(report.totalBytes);
  const objects = report.totalObjects == null ? "Object count unavailable" : `${formatCount(report.totalObjects)} objects`;
  const inventory = `${report.stores.length} stores · ${objects}`;

  // Assign dedicated stores to their sole connected project. Keep shared and
  // unattributed stores separate rather than inventing per-file ownership.
  const groups = new Map<string, { label: string; stores: BlobStorageReport["stores"] }>();
  for (const store of report.stores) {
    const projects = [...store.projects].sort((a, b) => a.id.localeCompare(b.id));
    const key = store.connectionsComplete && projects.length > 0 ? projects.map(p => p.id).join("|") : store.id;
    const label = !store.connectionsComplete ? "Project attribution unavailable" : projects.length === 0 ? "Unconnected store" : `${projects.length > 1 ? "Shared: " : ""}${projects.map(p => p.name).join(" + ")}`;
    const group = groups.get(key) ?? { label, stores: [] };
    group.stores.push(store);
    groups.set(key, group);
  }
  const rows = [...groups.values()].map(group => {
    const size = group.stores.every(s => s.size != null) ? group.stores.reduce((sum, s) => sum + s.size!, 0) : null;
    const count = group.stores.every(s => s.count != null) ? group.stores.reduce((sum, s) => sum + s.count!, 0) : null;
    const stores = group.stores.map(s => `${s.name} (${[s.size == null ? "size unavailable" : bytes(s.size), s.access, s.region, s.status ? `status: ${s.status}` : undefined].filter(Boolean).join(" · ")})`).join("; ");
    text.push(`- ${group.label}: ${size == null ? "Unavailable" : bytes(size)} · ${count == null ? "object count unavailable" : `${formatCount(count)} objects`}`, `  ${stores}`);
    return `<tr>
      <td style="padding:9px 6px 9px 0;border-bottom:1px solid #f1f5f9;vertical-align:top;font-size:12px;line-height:17px;color:#0f172a;"><strong>${escapeHtml(group.label)}</strong><br /><span style="font-size:11px;color:#64748b;overflow-wrap:anywhere;">${escapeHtml(stores)}</span></td>
      <td style="padding:9px 0 9px 6px;border-bottom:1px solid #f1f5f9;vertical-align:top;text-align:right;font-size:12px;line-height:17px;color:#334155;">${size == null ? "Unavailable" : bytes(size)}<br /><span style="font-size:11px;color:#64748b;">${count == null ? "Count unavailable" : `${formatCount(count)} objects`}</span></td>
    </tr>`;
  }).join("");
  text.push(`${allowanceLabel}: 1 GB (monthly average)`, `Total stored: ${total} · ${inventory}`);
  if (report.totalBytes == null) text.push("One or more store sizes missing.");
  return { text, html: `<tr><th scope="col" style="padding:10px 6px 6px 0;text-align:left;font-size:10px;color:#64748b;">Project / store</th><th scope="col" style="padding:10px 0 6px 6px;text-align:right;font-size:10px;color:#64748b;">Storage / objects</th></tr>
    ${rows}
    <tr>
    <td width="60%" style="padding:14px 8px 14px 0;vertical-align:top;"><div style="font-size:11px;color:#64748b;">${allowanceLabel}</div><div style="margin-top:4px;font-size:22px;font-weight:700;color:#0f172a;">1 GB</div><div style="margin-top:4px;font-size:11px;color:#64748b;">Monthly average</div></td>
    <td width="40%" style="padding:14px 0 14px 8px;text-align:right;vertical-align:top;"><div style="font-size:11px;color:#64748b;">Total stored</div><div style="margin-top:4px;font-size:22px;font-weight:700;color:#0f172a;">${escapeHtml(total)}</div><div style="margin-top:4px;font-size:11px;color:#64748b;">${escapeHtml(inventory)}</div>${report.totalBytes == null ? '<div style="margin-top:4px;font-size:11px;color:#92400e;">One or more store sizes missing.</div>' : ""}</td>
    </tr>` };
}

function renderUsageReport(usage: UsageReport) {
  const { vercel, resend } = splitUsageMetrics(usage.metrics);
  const vercelLogo = `<img src="https://assets.vercel.com/image/upload/q_auto/front/assets/design/vercel-triangle-black.png" width="16" height="14" alt="" style="display:block;border:0;outline:none;text-decoration:none;width:16px;height:14px;" />`;
  const resendLogo = `<img src="https://cdn.resend.com/brand/resend-wordmark-black.png" width="78" height="18" alt="Resend" style="display:block;border:0;outline:none;text-decoration:none;width:78px;height:18px;" />`;

  return `
    ${renderPlatformUsageTable(vercel, vercelLogo)}
    ${usage.blobStorage ? renderUsageTable({
      headerHtml: renderUsageBrandHeader({ logoHtml: vercelLogo, title: "Blob storage", subtitle: formatHumanDate(usage.blobStorage.observedAt, { withTime: true }) }),
      metrics: [],
      rowsHtml: blobStorageContent(usage.blobStorage, usage.metrics).html,
    }) : ""}
    ${renderUsageTable({
      headerHtml: renderUsageBrandHeader({
        logoHtml: resendLogo,
        subtitle: "Daily · Monthly",
      }),
      metrics: resend,
    })}`;
}

function renderRapidApiUsage(report?: RapidApiUsageReport, chartSources?: Record<number, string | null>) {
  if (!report) return "";
  const snapshot = report.snapshot;
  const dashboard = "https://rapidapi.com/console/5745913/billing/subscriptions-and-usage";
  if (!report.available || !snapshot) return renderUnavailableSection("RapidAPI · TV Roulette", report.detail, dashboard);
  const tracking = snapshot.trackingStartedAt
    ? `Tracking started ${formatHumanDate(snapshot.trackingStartedAt)}.`
    : "Tracking has not started yet.";
  return `${sectionLabel("RapidAPI · TV Roulette")}
    <tr><td style="padding:0 0 14px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;"><tr><td style="padding:18px;">
      <div style="font-size:17px;font-weight:700;color:#0f172a;">unogsNG · TV Roulette</div>
      <div style="padding:6px 0 12px;font-size:12px;line-height:1.6;color:#64748b;">${snapshot.dailyLimit.toLocaleString("en-US")} requests per subscription day · ${formatUsd(snapshot.overageRateUsd)} per extra request (configured plan). The allowance resets each day; it is not pooled across the month.${snapshot.dailyCapEnforced ? ` TV Roulette enforces a ${snapshot.dailyLimit}-request daily cap.` : ""}<br />Observed ${escapeHtml(formatHumanDate(snapshot.observedAt))}. ${escapeHtml(tracking)}</div>
      ${snapshot.periods.map((period, index) => {
        if (index > 0 && !period.days.some(day => day.requests != null)) return "";
        const source = chartSources === undefined ? `cid:${rapidApiChartId(index)}` : chartSources[index];
        const excessDays = period.days.filter(day => day.requests != null && day.requests > snapshot.dailyLimit);
        const excessRows = excessDays.map(day => `<tr><td style="padding:6px 6px 6px 0;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatHumanDate(day.start, { withTime: false }))}${day.status === "partial" ? ' <span style="font-size:10px;color:#64748b;">(partial)</span>' : ""}</td><td style="padding:6px;text-align:right;border-bottom:1px solid #f1f5f9;">${day.requests!.toLocaleString("en-US")}</td><td style="padding:6px 0 6px 6px;text-align:right;border-bottom:1px solid #f1f5f9;">${formatUsd((day.requests! - snapshot.dailyLimit) * snapshot.overageRateUsd)}</td></tr>`).join("");
        const excessTable = excessRows ? `<div style="padding:12px 0 4px;font-size:12px;font-weight:600;color:#334155;">Days over the free quota</div><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:12px;color:#334155;"><thead><tr><th scope="col" style="padding:6px 6px 6px 0;text-align:left;font-size:11px;color:#64748b;">Day (UTC)</th><th scope="col" style="padding:6px;text-align:right;font-size:11px;color:#64748b;">Calls</th><th scope="col" style="padding:6px 0 6px 6px;text-align:right;font-size:11px;color:#64748b;">Est. overage</th></tr></thead><tbody>${excessRows}</tbody></table>` : "";
        const chart = source ? `<img src="${escapeHtml(source)}" width="${RAPIDAPI_CHART_WIDTH}" height="${RAPIDAPI_CHART_HEIGHT}" alt="Cumulative estimated overage: ${formatUsd(estimatedOverage(period, snapshot))}. Days on horizontal axis; cost in USD on vertical axis." style="display:block;width:100%;max-width:100%;height:auto;border:0;" />` : '<div style="padding:12px 0;font-size:12px;color:#64748b;">Cost chart unavailable.</div>';
        return `<div style="padding:12px 0 6px;font-size:13px;font-weight:700;color:#0f172a;">${index === 0 ? "Current billing period" : "Previous billing period"}</div>
          <div style="font-size:12px;line-height:1.6;color:#475569;">Billing start: ${escapeHtml(formatHumanDate(period.start))}<br />Billing end: ${escapeHtml(formatHumanDate(period.end))} (exclusive)<br /><strong>${recordedRequests(period).toLocaleString("en-US")} recorded requests · ${formatUsd(estimatedOverage(period, snapshot))} estimated overage</strong></div>
          <div style="padding-top:14px;font-size:12px;font-weight:600;color:#334155;">Cumulative estimated overage · Daily calls</div>${chart}
          <div style="padding-top:6px;font-size:11px;color:#64748b;">Dashed line: ${snapshot.dailyLimit.toLocaleString("en-US")} free calls per day</div>${excessTable}`;
      }).join("")}
      <div style="padding-top:8px;font-size:11px;line-height:1.5;color:#64748b;">Recorded costs only · Orange points are partial days · Untracked and future days are blank.</div>
      <a href="${dashboard}" style="display:inline-block;padding:12px 0 0;font-size:12px;font-weight:700;color:#1a73e8;text-decoration:none;">Open RapidAPI billing →</a>
    </td></tr></table></td></tr>`;
}

function rapidApiUsageText(report?: RapidApiUsageReport): string[] {
  if (!report) return [];
  const lines = ["", "RAPIDAPI · UNOGSNG · TV ROULETTE"];
  const snapshot = report.snapshot;
  if (!report.available || !snapshot) return [...lines, `Unavailable: ${report.detail}`];
  lines.push(`${snapshot.dailyLimit} requests per subscription day · ${formatUsd(snapshot.overageRateUsd)} per extra request (configured plan). The allowance resets daily.${snapshot.dailyCapEnforced ? ` TV Roulette enforces a ${snapshot.dailyLimit}-request daily cap.` : ""}`,
    `Observed ${formatHumanDate(snapshot.observedAt)}. ${snapshot.trackingStartedAt ? `Tracking started ${formatHumanDate(snapshot.trackingStartedAt)}.` : "Tracking has not started yet."}`);
  snapshot.periods.forEach((period, index) => {
    if (index > 0 && !period.days.some(day => day.requests != null)) return;
    lines.push(index === 0 ? "Current billing period" : "Previous billing period",
      `Billing start: ${formatHumanDate(period.start)}`,
      `Billing end: ${formatHumanDate(period.end)} (exclusive)`,
      `${recordedRequests(period)} recorded requests · ${formatUsd(estimatedOverage(period, snapshot))} estimated overage`);
    const excessDays = period.days.filter(day => day.requests != null && day.requests > snapshot.dailyLimit);
    if (excessDays.length) lines.push("Days over the free quota:", ...excessDays.map(day => `- ${formatHumanDate(day.start)}: ${day.requests} calls · ${formatUsd((day.requests! - snapshot.dailyLimit) * snapshot.overageRateUsd)} estimated overage${day.status === "partial" ? " (partial day)" : ""}`));
  });
  lines.push("Recorded costs only. Untracked and future days are omitted.",
    "https://rapidapi.com/console/5745913/billing/subscriptions-and-usage");
  return lines;
}

const PERSON_QUOTE_MAX = 220;

/** Shorten long quoted posts at a word boundary; the source link has the full text. */
export function trimQuote(quote: string, max = PERSON_QUOTE_MAX) {
  const text = quote.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:–—-]+$/, "")}…`;
}

/** Gmail shows this next to the subject: lead with the day's first real item. */
export function briefPreheader(brief: DailyBrief) {
  const parts: string[] = [];
  for (const person of PEOPLE) {
    const item = materialPersonItems(brief.people.find((p) => p.id === person.id))[0];
    if (item) {
      parts.push(item.summary);
      break;
    }
  }
  const trends = (brief.trends?.regions ?? [])
    .find((region) => region.id === "us")
    ?.items.slice(0, 3)
    .map((item) => item.titleEn || item.title)
    .filter(Boolean);
  if (trends?.length) parts.push(`Trending: ${trends.join(", ")}`);
  const text = parts.join(" · ") || `${briefWindowLabel(brief)} of news, trends and Reddit`;
  return text.length > 150 ? `${text.slice(0, 147).trimEnd()}…` : text;
}

function renderPeopleCard(brief: DailyBrief) {
  const accents = ["#0d9488", "#2563eb", "#db2777", "#ca8a04", "#7c3aed", "#c2410c"];
  const rows = PEOPLE.flatMap((person, index) => {
    const items = materialPersonItems(brief.people.find((p) => p.id === person.id));
    if (items.length === 0) return [];
    const accent = accents[index % accents.length];
    const itemHtml = items
      .map((item, itemIndex) => {
        const link = item.sourceUrl ? sourceLink(item.sourceUrl, postLinkLabel(item.sourceName)) : "";
        const quote = item.quote?.trim();
        return `<div style="margin-top:${itemIndex === 0 ? "4px" : "10px"};font-size:15px;line-height:1.55;color:#334155;">${escapeHtml(item.summary)}${link}</div>${
          quote
            ? `<div style="margin-top:7px;font-size:13px;line-height:1.5;color:#64748b;border-left:3px solid ${accent};padding:1px 0 1px 11px;font-style:italic;">“${escapeHtml(trimQuote(quote))}”</div>`
            : ""
        }`;
      })
      .join("");
    return [`<tr>
      <td style="padding:14px 18px;vertical-align:top;">
        <div style="font-size:13px;font-weight:800;color:${accent};letter-spacing:0.01em;">${escapeHtml(person.name)}</div>
        ${itemHtml}
      </td>
    </tr>`];
  });
  if (rows.length === 0) return "";
  const body = rows.join(`<tr><td style="padding:0 18px;"><div style="height:1px;background:#f1f5f9;line-height:1px;font-size:1px;">&nbsp;</div></td></tr>`);
  return `<tr>
    <td style="padding:0 0 12px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #dbe3ec;border-radius:14px;">${body}</table>
    </td>
  </tr>`;
}

export function renderBriefHtml(brief: DailyBrief) {
  const date = formatHumanDate(brief.generatedAt);
  const dateShort = formatHumanDate(brief.generatedAt, { withTime: false });
  const marketsUrl = getMarketsPageUrl();
  if (!marketsUrl) {
    console.warn(
      "email: markets CTA omitted — set MARKETS_PAGE_SECRET and APP_BASE_URL (or Vercel URL envs)",
    );
  }

  const peopleMissing = peopleNotice(brief);
  const peopleCard = renderPeopleCard(brief) + (peopleMissing ? unavailableNotice(peopleMissing) : "");
  const regions = brief.trends?.regions ?? [];
  const trendSections = ["us", "thailand"]
    .map((id) => regions.find((r) => r.id === id))
    .map((region) => (region ? renderFullTrendSection(region) : ""))
    .join("");

  const crossRegion =
    brief.trends?.crossRegion?.length > 0
      ? `<tr>
        <td style="padding:0 0 12px 0;">
          <div style="font-size:13px;line-height:1.5;color:#475569;background:#ffffff;border:1px solid #dbe3ec;border-radius:12px;padding:11px 16px;">
            <span style="font-weight:800;color:#0f172a;">Rising in 2+ regions:</span>
            ${escapeHtml(brief.trends.crossRegion.join(" · "))}
          </div>
        </td>
      </tr>`
      : "";
  const hasTrends =
    regions.some((region) => region.items.length > 0) || (brief.trends?.crossRegion?.length ?? 0) > 0;
  const trendsHtml = hasTrends
    ? `${trendSections}${crossRegion}`
    : regions.length > 0
      ? unavailableNotice(TRENDS_UNAVAILABLE)
      : "";
  const redditHtml = renderRedditSection(brief.reddit ?? []);

  const marketsButton = marketsUrl
    ? `<tr><td style="padding:16px 0 0 0;">
        <a href="${escapeHtml(marketsUrl)}" style="display:inline-block;background:#ffffff;color:#0f172a;font-size:14px;font-weight:800;text-decoration:none;border-radius:10px;padding:11px 18px;">Open markets brief →</a>
        <div style="margin-top:9px;font-size:12px;line-height:1.5;color:#bfdbfe;">Watchlist, earnings, sentiment, insider buying and charts</div>
      </td></tr>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>Markets, News &amp; Trends · ${escapeHtml(dateShort)}</title>
    <style type="text/css">
      :root { color-scheme: light; supported-color-schemes: light; }
      @media only screen and (max-width: 620px) {
        .brief-hero { padding:22px 20px !important; }
        .brief-shell { padding:16px 8px !important; }
        .reddit-tile { height:100px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:${FONT};">
    <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">
      ${escapeHtml(briefPreheader(brief))}
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;">
      <tr>
        <td class="brief-shell" align="center" style="padding:24px 12px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;margin:0 auto;">
            <tr>
              <td style="padding:0 0 16px 0;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0f172a;background-image:linear-gradient(135deg,#0f172a 0%,#1e3a8a 100%);border-radius:18px;">
                  <tr>
                    <td class="brief-hero" style="padding:24px 26px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                        <tr><td>
                          <div style="font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:#93c5fd;">${escapeHtml(date)} · ${briefWindowLabel(brief)}</div>
                          <div style="margin-top:6px;font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-0.02em;color:#ffffff;">Markets, News &amp; Trends</div>
                        </td></tr>
                        ${marketsButton}
                      </table>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            ${peopleCard ? `${sectionLabel("Speeches &amp; announcements", { first: true })}${peopleCard}` : ""}

            ${trendsHtml ? `${sectionLabel("Web trends", { first: !peopleCard })}${trendsHtml}` : ""}

            ${redditHtml ? `${sectionLabel("Reddit", { first: !peopleCard && !trendsHtml })}${redditHtml}` : ""}

            <tr>
              <td style="padding:18px 8px 8px 8px;text-align:center;">
                <div style="font-size:12px;line-height:1.6;color:#94a3b8;">
                  Daily Emails · ${escapeHtml(brief.model)}
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function renderBriefText(brief: DailyBrief) {
  const lines = [
    "Markets, News & Trends",
    `${briefWindowLabel(brief)} · ${formatHumanDate(brief.generatedAt)} · ${brief.model}`,
  ];

  const marketsUrl = getMarketsPageUrl();
  if (marketsUrl) {
    lines.push(
      "",
      "MARKETS BRIEF",
      "Watchlist, earnings, sentiment, insider buying and charts:",
      marketsUrl,
    );
  }

  const spokenPeople = PEOPLE.filter(
    (person) =>
      materialPersonItems(brief.people.find((p) => p.id === person.id)).length >
      0,
  );
  const peopleMissing = peopleNotice(brief);
  if (spokenPeople.length > 0 || peopleMissing) {
    lines.push("", "SPEECHES & ANNOUNCEMENTS");
    for (const person of spokenPeople) {
      const section = brief.people.find((p) => p.id === person.id);
      lines.push("", person.name);
      for (const item of materialPersonItems(section)) {
        lines.push(item.summary);
        if (item.quote) lines.push(`  “${trimQuote(item.quote)}”`);
        if (item.sourceUrl) lines.push(`  ${item.sourceUrl}`);
      }
    }
    if (peopleMissing) lines.push("", peopleMissing);
  }

  const trendRegions = brief.trends?.regions ?? [];
  const hasTrendContent =
    trendRegions.some((region) => region.items.length > 0) ||
    (brief.trends?.crossRegion?.length ?? 0) > 0;
  if (hasTrendContent) {
    lines.push("", "WEB TRENDS");
    for (const region of trendRegions) {
      lines.push("", region.label);
      if (region.items.length === 0) {
        lines.push("- Trends unavailable today.");
        continue;
      }
      for (const item of region.items) {
        const en = item.titleEn.trim();
        const original = item.title.trim();
        const title =
          en &&
          original &&
          en.toLowerCase() !== original.toLowerCase() &&
          !looksNonEnglish(original)
            ? `${en} (${original})`
            : en || original;
        lines.push(`#${item.rank} ${title} · ${item.approxTraffic}`);
        if (item.descriptionEn?.trim()) {
          lines.push(`  ${item.descriptionEn.trim()}`);
        }
        const headline = trendHeadline(item);
        if (headline) {
          const source = item.newsSource ? `${item.newsSource} — ` : "";
          const url = item.newsUrl ? ` (${item.newsUrl})` : "";
          lines.push(`  ${source}${headline}${url}`);
        }
      }
    }
    if (brief.trends?.crossRegion?.length) {
      lines.push(
        "",
        `Also rising in 2+ regions: ${brief.trends.crossRegion.join(" · ")}`,
      );
    }
  } else if (trendRegions.length > 0) {
    lines.push("", "WEB TRENDS", TRENDS_UNAVAILABLE);
  }

  const redditFeeds = (brief.reddit ?? []).filter((feed) => feed.posts.length > 0);
  const redditMissing = redditNotice(brief.reddit ?? []);
  if (redditFeeds.length > 0 || redditMissing) {
    lines.push("", "REDDIT");
    for (const feed of redditFeeds) {
      lines.push("", `${feed.label} (${redditWindowLabel(feed.window)})`);
      for (const [index, post] of feed.posts.entries()) {
        lines.push(`${index + 1}. ${post.title}`);
        lines.push(`   ${post.permalink}`);
      }
    }
    if (redditMissing) lines.push("", redditMissing);
  }

  return lines.join("\n");
}

function renderOverviewStat(label: string, value: string, detail: string) {
  return `<td class="stack-col" width="33.33%" style="width:33.33%;padding:0 5px;vertical-align:top;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #dbe3ec;border-radius:14px;">
      <tr><td style="padding:16px 14px;">
        <div style="font-size:10px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">${escapeHtml(label)}</div>
        <div style="margin-top:8px;font-size:26px;line-height:1.2;font-weight:750;color:#0f172a;">${escapeHtml(value)}</div>
        <div style="margin-top:6px;font-size:12px;line-height:1.5;color:#64748b;">${escapeHtml(detail)}</div>
      </td></tr>
    </table>
  </td>`;
}

export function renderOperationsHtml(report: OperationsReport, chartSources?: Record<number, string | null>, billingChartSource?: string | null) {
  const { usage, gcpBilling: billing } = report;
  const date = formatHumanDate(report.generatedAt);
  const dateShort = formatHumanDate(report.generatedAt, { withTime: false });
  const totals = siteTotals(report.sites);
  const unavailable = usage.metrics.filter((metric) => !metric.available).length;
  const billingRange = billing && !billing.error
    ? formatBillingRange(billing.startDate, billing.endDate)
    : "Report unavailable";
  const preheader = `Site performance, cloud costs and provider quotas · ${usage.watch.length} quota readings to watch · ${dateShort}`;

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light" />
    <title>Analytics, Billing &amp; Usage · ${escapeHtml(dateShort)}</title>
    <style type="text/css">
      @media only screen and (max-width:620px) {
        .stack-col { display:block !important;width:100% !important;max-width:100% !important;box-sizing:border-box !important;padding-left:0 !important;padding-right:0 !important; }
        .stack-col + .stack-col { padding-top:10px !important; }
        .operations-hero { padding:24px 20px !important; }
        .usage-label,.usage-value { display:block !important;width:100% !important;box-sizing:border-box !important;white-space:normal !important;text-align:left !important; }
        .usage-label { border-bottom:0 !important;padding-bottom:4px !important; }
        .usage-value { padding:0 0 12px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:${FONT};">
    <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">${escapeHtml(preheader)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:28px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;">
          <tr><td style="padding:0 0 14px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#134e4a;background-image:linear-gradient(135deg,#0f172a,#134e4a);border-radius:18px;">
              <tr><td class="operations-hero" style="padding:22px 26px;">
                <div style="font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:#99f6e4;">${escapeHtml(date)} · Operations</div>
                <div style="margin-top:6px;font-size:24px;line-height:1.2;font-weight:800;letter-spacing:-0.02em;color:#ffffff;">Analytics, Billing &amp; Usage</div>
              </td></tr>
            </table>
          </td></tr>
          <tr><td style="padding:0 0 16px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
              ${renderOverviewStat("Users yesterday", totals.reporting ? formatCount(totals.users) : "Unavailable", totals.reporting ? `${formatDeltaPercent(totals.delta)} vs prior day · ${totals.reporting} of ${report.sites.length} sites` : "No sites reporting")}
              ${renderOverviewStat("Cloud spend", billing && !billing.error ? formatUsd(billing.total) : "Unavailable", billingRange)}
              ${renderOverviewStat("Quota watch", String(usage.watch.length), usage.metrics.length ? `${unavailable} unavailable · alert at ${usage.thresholdPercent}%` : "Readings unavailable")}
            </tr></table>
          </td></tr>
          ${sectionLabel("Quota watch", { first: true })}
          ${renderUsageWatch(usage)}
          ${report.sites.length ? renderSitesSection(report.sites) : renderUnavailableSection("Google Analytics", ANALYTICS_UNAVAILABLE)}
          ${billing ? renderGcpBillingSection(billing, billingChartSource) : renderUnavailableSection("Google Cloud Billing", BILLING_UNAVAILABLE)}
          ${renderRapidApiUsage(usage.rapidApi, chartSources)}
          ${sectionLabel("Provider usage")}
          <tr><td style="padding:0 4px 12px;font-size:12px;line-height:1.5;color:#64748b;">Observed ${escapeHtml(formatHumanDate(usage.collectedAt))}. Usage is collected before both daily emails are sent. Cached readings and reset times are labeled below.</td></tr>
          ${renderUsageReport(usage)}
          <tr><td style="padding:20px 8px 8px;text-align:center;font-size:12px;line-height:1.6;color:#64748b;">Daily Emails · Analytics, billing and usage<br />Each report keeps its own date range and freshness notes.</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}

export function renderOperationsText(report: OperationsReport) {
  const { usage } = report;
  const lines = [
    "Daily Analytics, Billing & Usage",
    formatHumanDate(report.generatedAt),
    `Usage observed ${formatHumanDate(usage.collectedAt)}; collected before both daily emails are sent.`,
  ];
  if (report.sites?.length) {
    lines.push("", "GOOGLE ANALYTICS");
    for (const site of report.sites) {
      lines.push("", site.label);
      if (site.error) {
        lines.push(`  Error: ${site.error}`);
        continue;
      }
      const usersDelta = formatDeltaPercent(
        percentChange(site.metrics.activeUsers, site.previous.activeUsers),
      );
      const sessionsDelta = formatDeltaPercent(
        percentChange(site.metrics.sessions, site.previous.sessions),
      );
      const viewsDelta = formatDeltaPercent(
        percentChange(
          site.metrics.screenPageViews,
          site.previous.screenPageViews,
        ),
      );
      lines.push(
        `  Yesterday (${formatHumanDate(site.date, { withTime: false })})`,
      );
      lines.push(
        `  Users: ${Math.round(site.metrics.activeUsers)} (${usersDelta})`,
      );
      lines.push(
        `  Sessions: ${Math.round(site.metrics.sessions)} (${sessionsDelta})`,
      );
      lines.push(
        `  Pageviews: ${Math.round(site.metrics.screenPageViews)} (${viewsDelta})`,
      );
      lines.push(`  Bounce: ${formatBounceRate(site.metrics.bounceRate)}`);
      lines.push(
        `  Avg duration: ${formatSessionDuration(site.metrics.averageSessionDuration)}`,
      );
      if (site.dailySeries?.length) {
        const trend = site.dailySeries
          .map((p) => `${shortWeekday(p.date)} ${Math.round(p.activeUsers)}`)
          .join(" · ");
        lines.push(`  Users last 7 days: ${trend}`);
      }
      const mtd = site.monthToDate;
      if (mtd) {
        lines.push(
          `  Month to date (${formatHumanDate(site.monthStart, { withTime: false })} – ${formatHumanDate(site.date, { withTime: false })})`,
        );
        lines.push(`  Users: ${Math.round(mtd.activeUsers)}`);
        lines.push(`  Sessions: ${Math.round(mtd.sessions)}`);
        lines.push(`  Pageviews: ${Math.round(mtd.screenPageViews)}`);
        lines.push(`  Bounce: ${formatBounceRate(mtd.bounceRate)}`);
        lines.push(
          `  Avg duration: ${formatSessionDuration(mtd.averageSessionDuration)}`,
        );
      }
    }
  } else {
    lines.push("", "GOOGLE ANALYTICS", ANALYTICS_UNAVAILABLE);
  }

  if (report.gcpBilling) {
    const billing = report.gcpBilling;
    const billingStart = lines.length;
    try {
      lines.push("", "GOOGLE CLOUD BILLING");
      lines.push(
        `${billing.accountLabel} · ${billing.period === "latest_month" ? "latest month" : billing.period === "trailing" ? `last ${TRAILING_BILLING_DAYS} days` : "month to date"} ${formatBillingRange(billing.startDate, billing.endDate)}`,
      );
      if (billing.error) {
        lines.push(`  Error: ${billing.error}`);
      } else {
        const delta = billingPercentChange(billing.total, billing.previousTotal);
        const hero =
          billing.comparisonAvailable === false ? "Comparison unavailable" : delta === null
            ? "New"
            : `${formatHeroChangePercent(delta)} (${formatUsd(billing.total - billing.previousTotal)})`;
        lines.push(`  Total: ${formatUsd(billing.total)} ${hero}`);
        lines.push(
          `  vs ${formatBillingRange(billing.previousStartDate, billing.previousEndDate)}`,
        );
        if (billing.insight) lines.push(`  ${billing.insight}`);
        if (billing.freshnessNote) lines.push(`  ${formatHumanDatesInText(billing.freshnessNote)}`);
        lines.push("  Cumulative reported net cost:");
        const costPoints = cumulativeBillingSeries(billing);
        for (const point of costPoints) {
          const events = billing.days.find(day => day.date === new Date(point.at).toISOString().slice(0, 10))?.billedEvents;
          lines.push(`  - ${formatHumanDate(new Date(point.at).toISOString(), { withTime: false })}: ${formatUsd(point.cost)}${events == null ? "" : ` · ${formatCallCount(events)} billed events`}`);
        }
        if (costPoints.length < billing.days.length || costPoints.slice(1).some(p => p.startsSegment)) lines.push("  Reported dates only; missing dates are gaps.");
        const listed = new Set<string>();
        const skuLines = (group: { skus: GcpBillingReport["apiUsage"][number]["skus"] }) => {
          for (const sku of group.skus) {
            lines.push(
              `      ${sku.name}: ${formatSkuUsage(sku.quantity, sku.unit, sku.freeMonthly)}`,
            );
          }
        };
        lines.push(
          `  Billed usage this month ${formatBillingRange(billing.apiUsageStartDate, billing.apiUsageEndDate)} (from the 1st)`,
        );
        for (const service of billing.services) {
          const serviceDelta = billingPercentChange(service.usageCost, service.previousCost);
          lines.push(
            `  - ${service.name}: ${formatUsd(service.usageCost)} (${billing.comparisonAvailable === false ? "Comparison unavailable" : formatChangePercent(serviceDelta)})${service.calls ? ` · ${formatCallCount(service.calls)} billed events` : ""}`,
          );
          const group = (billing.apiUsage ?? []).find((g) => g.name === service.name);
          if (group) {
            listed.add(group.name);
            skuLines(group);
          }
        }
        for (const group of billing.apiUsage ?? []) {
          if (listed.has(group.name)) continue;
          lines.push(
            `  - ${group.name}${group.calls ? `: ${formatCallCount(group.calls)} billed events` : ""}`,
          );
          skuLines(group);
        }
      }
    } catch (error) {
      console.warn("gcp-billing: email text failed", error);
      lines.splice(billingStart);
      lines.push("", "GOOGLE CLOUD BILLING", BILLING_UNAVAILABLE);
    }
    lines.push(`  ${billing.reportsUrl}`);
  } else {
    lines.push("", "GOOGLE CLOUD BILLING", BILLING_UNAVAILABLE);
  }

  lines.push("", "USAGE WATCH");
  if (usage.watch.length === 0) {
    lines.push(
      usageWatchSummary(usage),
    );
  } else {
    for (const m of usage.watch) {
      lines.push(
        `- ${m.label}: ${m.percent}% · ${usageWatchDetail(m)}`,
      );
    }
  }

  lines.push(...rapidApiUsageText(usage.rapidApi));
  const { vercel, resend } = splitUsageMetrics(usage.metrics);
  if (vercel.length > 0) {
    lines.push("", "VERCEL USAGE");
    for (const m of vercel) {
      if (!m.available) {
        lines.push(`- ${m.label}: unavailable — ${formatHumanDatesInText(m.detail)}`);
        continue;
      }
      lines.push(
        `- ${m.label}: ${formatMetricUsed(m)}${m.limitBasis === "snapshot" ? "" : ` / ${formatMetricLimit(m)}`} (${m.limitBasis === "snapshot" ? "Snapshot only" : m.limitBasis === "unknown" ? "Cap unverified" : m.limit == null ? "No cap" : `${m.percent}%${m.limitBasis === "budget" ? " of budget" : ""}`})`,
      );
      lines.push(`  ${formatHumanDatesInText(m.detail)}`);
    }
  }
  if (resend.length > 0) {
    lines.push("", "RESEND USAGE");
    for (const m of resend) {
      if (!m.available) {
        lines.push(`- ${m.label}: unavailable — ${formatHumanDatesInText(m.detail)}`);
        continue;
      }
      lines.push(
        `- ${m.label}: ${formatMetricUsed(m)}${m.limitBasis === "snapshot" ? "" : ` / ${formatMetricLimit(m)}`} (${m.limitBasis === "snapshot" ? "Snapshot only" : m.limitBasis === "unknown" ? "Cap unverified" : m.limit == null ? "No cap" : `${m.percent}%${m.limitBasis === "budget" ? " of budget" : ""}`})`,
      );
      lines.push(`  ${formatHumanDatesInText(m.detail)}`);
    }
  }

  if (usage.blobStorage) {
    lines.push("", "BLOB STORAGE", formatHumanDate(usage.blobStorage.observedAt, { withTime: true }), ...blobStorageContent(usage.blobStorage, usage.metrics).text);
  }

  return lines.join("\n");
}

export function getEmailConfiguration() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is required");
  }
  return { apiKey, from: getEmailFrom(), to: getEmailTo() };
}

async function sendEmail(kind: "brief" | "operations", subject: string, html: string, text: string, attachments: InlineChartAttachment[] = []) {
  const { apiKey, from, to } = getEmailConfiguration();
  const body = JSON.stringify({ from, to: [to], subject, html, text, ...(attachments.length ? { attachments } : {}) });
  const idempotencyKey = `daily-${kind}/${createHash("sha256").update(body).digest("hex")}`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    signal: AbortSignal.timeout(20_000),
    body,
  });

  const payload = (await response.json().catch(() => null)) as {
    id?: string;
    message?: string;
    name?: string;
  } | null;

  if (!response.ok) {
    throw new Error(
      `Resend error: ${payload?.message || response.statusText || response.status}`,
    );
  }

  if (!payload?.id) {
    throw new Error("Resend accepted the request without an email id");
  }

  return { id: payload.id };
}

export async function sendBriefEmail(brief: DailyBrief) {
  getEmailConfiguration();
  const dateLabel = formatHumanDate(brief.generatedAt, { withTime: false });
  return sendEmail("brief", `Markets, News & Trends · ${dateLabel}`, renderBriefHtml(brief), renderBriefText(brief));
}

export async function sendOperationsEmail(report: OperationsReport) {
  getEmailConfiguration();
  const dateLabel = formatHumanDate(report.generatedAt, { withTime: false });
  const [rapidApiCharts, billingCharts] = await Promise.all([rapidApiChartAttachments(report.usage.rapidApi), gcpBillingChartAttachments(report.gcpBilling)]);
  const attachments = [...billingCharts, ...rapidApiCharts];
  const chartSources = Object.fromEntries([0, 1].map(index => [index, attachments.some(a => a.content_id === rapidApiChartId(index)) ? `cid:${rapidApiChartId(index)}` : null]));
  return sendEmail("operations", `Analytics, Billing & Usage · ${dateLabel}`, renderOperationsHtml(report, chartSources, billingCharts.length ? `cid:${GCP_COST_CHART_ID}` : null), renderOperationsText(report), attachments);
}
