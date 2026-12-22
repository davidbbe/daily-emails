import { generateText, Output } from "ai";
import { z } from "zod";
import {
  getModel,
  getBriefModelSettings,
  PEOPLE,
  PERSON_NEWS_LIMIT,
  type PersonConfig,
  TICKERS,
  isOvernightTicker,
  personPickCount,
  personSocial,
  tickerNames,
} from "@/lib/config";
import type { BriefSnapshot } from "@/lib/history";
import type { SiteAnalytics } from "@/lib/analytics";
import type { NewsItem, ResearchBundle } from "@/lib/research";
import type { RedditSubFeed } from "@/lib/reddit";
import type { SentimentReport } from "@/lib/sentiment";
import { buildBriefTrends, type BriefTrends } from "@/lib/trends";
import { headlineAttributesTo, isOwnPost, verifiedQuote } from "@/lib/attribution";
import { clarifyCompanies } from "@/lib/company-names";
import { emptyInsiderBrief, type InsiderBrief } from "@/lib/openinsider";
import { isSameStory } from "@/lib/dedupe";
import { checkedFlag } from "@/lib/signal";
import { annotateValuation, type TickerValuation } from "@/lib/valuation";
import { buildWhaleBrief, type WhaleBrief } from "@/lib/whale-brief";
import type { GcpBillingReport } from "@/lib/gcp-billing";
import type { EarningsTiming } from "@/lib/earnings";

export const BULLET_FLAGS = ["Watch", "Noise", "Actionable"] as const;
export type BulletFlag = (typeof BULLET_FLAGS)[number];

export type BriefBullet = {
  text: string;
  flag: BulletFlag;
  sourceUrl?: string;
  sourceTitle?: string;
  /** Short publisher name, e.g. Reuters */
  sourceName?: string;
};

export type TickerBrief = {
  id: string;
  label: string;
  bullets: BriefBullet[];
  whyItMatters: string;
  overnightOpener: string;
};

export type PersonItem = {
  summary: string;
  quote?: string;
  sourceUrl?: string;
  sourceName?: string;
};

export type PersonBrief = {
  id: string;
  name: string;
  items: PersonItem[];
  summary: string;
  quote?: string;
  sourceUrl?: string;
};

export function isMaterialPersonSummary(summary: string | undefined): boolean {
  const text = summary?.trim() ?? "";
  return text.length > 0 && text.toLowerCase() !== "none found";
}

/** Filler the model (or older saved briefs) used when there was no real session headline. */
const SESSION_FILLER = /^(session context (is )?unavailable|no (notable )?session|quiet overnight|no overnight|none found|n\/a)\b/i;

/** Session context worth showing, or "" for filler. Also used to clean older saved briefs. */
export function meaningfulSessionContext(value: string | null | undefined): string {
  const text = value?.trim() ?? "";
  return text && !SESSION_FILLER.test(text) ? text : "";
}

export function materialPersonItems(
  person: PersonBrief | undefined,
): PersonItem[] {
  if (!person) return [];
  const fromItems = (person.items ?? []).filter((item) =>
    isMaterialPersonSummary(item.summary),
  );
  if (fromItems.length > 0) return fromItems;
  if (!isMaterialPersonSummary(person.summary)) return [];
  return [
    {
      summary: person.summary.trim(),
      quote: person.quote,
      sourceUrl: person.sourceUrl,
    },
  ];
}

export type EarningsEvent = {
  tickerId: string;
  label: string;
  previousDate?: string;
  nextDate?: string;
  nextConfirmed?: boolean;
  nextTiming?: EarningsTiming;
};

export type DailyBrief = {
  tickers: TickerBrief[];
  people: PersonBrief[];
  /** People whose remarks could not be checked today (feed or AI failure). */
  peopleUnavailable?: string[];
  earningsCalendar: EarningsEvent[];
  /** Tickers whose earnings dates could not be checked today. */
  earningsUnavailable?: string[];
  trends: BriefTrends;
  /** Top Reddit posts — pass-through, no LLM */
  reddit: RedditSubFeed[];
  /** GA4 site overviews — pass-through, no LLM */
  sites: SiteAnalytics[];
  /** Cloud Billing report — pass-through, no LLM */
  gcpBilling: GcpBillingReport | null;
  /** Fear & greed meters + per-ticker proxies — pass-through, no LLM */
  sentiment: SentimentReport;
  /** Open-market Form 4 buys/sells for the hosted markets page */
  insiders: InsiderBrief;
  /** Superinvestor 13F briefing for the hosted markets page */
  whales: WhaleBrief;
  /** Value multiples for listed equity tickers, plus a short LLM take */
  valuation: TickerValuation[];
  generatedAt: string;
  model: string;
  windowHours: number;
  hasPreviousBrief: boolean;
};

const flagSchema = z.enum(BULLET_FLAGS);
// OpenAI requires every wire field. Normalize nullable fields to the existing
// undefined representation after validation; the SDK sends the input schema.
const nullableString = z.string().nullable().transform((value) => value ?? undefined);
const nullableSourceIndex = z.number().int().nullable().transform((value) => value ?? undefined);

/** How likely a person's remark is to move stock or crypto prices. Only high/medium reach the email. */
export const MARKET_IMPACT = ["high", "medium", "low", "none"] as const;
export type MarketImpact = (typeof MARKET_IMPACT)[number];
/**
 * The wire schema still advertises the strict enum, but validation accepts any string so
 * one odd value ("High", "moderate") cannot fail the whole core brief. Unrecognized
 * ratings count as "low" and are filtered out like other low-impact remarks.
 */
const marketImpactSchema = z
  .string()
  .meta({ enum: [...MARKET_IMPACT] })
  .transform((value): MarketImpact => {
    const normalized = value.trim().toLowerCase();
    return (MARKET_IMPACT as readonly string[]).includes(normalized) ? (normalized as MarketImpact) : "low";
  });
const SHOWN_IMPACT = new Set<string>(["high", "medium"]);

const coreBriefSchema = z.object({
  tickers: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      bullets: z.array(
        z.object({
          text: z.string(),
          flag: flagSchema,
          sourceIndex: nullableSourceIndex,
        }),
      ),
      whyItMatters: z.string(),
      overnightOpener: nullableString,
    }),
  ),
  people: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      summary: nullableString,
      quote: nullableString,
      sourceIndex: nullableSourceIndex,
      items: z
        .array(
          z.object({
            summary: z.string(),
            quote: nullableString,
            sourceIndex: nullableSourceIndex,
            marketImpact: marketImpactSchema,
          }),
        )
        .nullable()
        .transform((value) => value ?? undefined),
    }),
  ),
});

function formatIndexedNews(items: NewsItem[], limit = 5) {
  if (items.length === 0) return "- (no headlines in window)";
  return items
    .slice(0, limit)
    .map(
      (item, index) =>
        `- [${index}] ${item.publishedAt} | ${clarifyCompanies(item.title)}${item.source ? ` [${item.source}]` : ""} | ${item.link}`,
    )
    .join("\n");
}

/**
 * The only items a person's remarks may come from: their own posts, or headlines that
 * present them as the speaker. The model indexes into this list, so coverage that is
 * merely about someone can never be shown as something they said.
 */
export function personSources(bundle: ResearchBundle, person: PersonConfig): NewsItem[] {
  const items = bundle.people[person.id] ?? [];
  const posts = items.filter(isOwnPost);
  if (posts.length > 0) return posts;
  return items
    .filter((item) => headlineAttributesTo(person.name, item.title))
    .slice(0, PERSON_NEWS_LIMIT);
}

function formatSources(bundle: ResearchBundle) {
  const lines: string[] = [];

  for (const ticker of TICKERS) {
    lines.push(`\n## ${ticker.label} (id=${ticker.id})`);
    lines.push(bundle.feedErrors?.[ticker.id] ? "- (news feed unavailable; do not infer a quiet session)" : formatIndexedNews(bundle.tickers[ticker.id] ?? []));
  }

  for (const person of PEOPLE) {
    const social = personSocial(person);
    const items = personSources(bundle, person);
    const hasOwnPosts = items.some(isOwnPost);
    const kind =
      social === "x" && hasOwnPosts
        ? "own X posts from the last 24 hours"
        : social === "truth" && hasOwnPosts
          ? "own Truth Social posts from the last 24 hours"
          : "headlines";
    lines.push(
      `\n## ${person.name} (id=${person.id}) — ${kind}; pick up to ${personPickCount(person)}`,
    );
    lines.push(formatIndexedNews(items, items.length));
  }

  return lines.join("\n");
}

function resolveSource(
  items: NewsItem[] | undefined,
  sourceIndex: number | undefined,
): { sourceUrl?: string; sourceTitle?: string; sourceName?: string } {
  if (sourceIndex === undefined || !items?.length) return {};
  const item = items[sourceIndex];
  if (!item) return {};
  return {
    sourceUrl: item.link,
    sourceTitle: item.title,
    sourceName: item.source,
  };
}

/** The model that actually wrote the answer, which differs from the request after a Gateway fallback. */
function answeringModel(metadata: unknown): string | undefined {
  const routing = (metadata as { gateway?: { routing?: { canonicalSlug?: unknown } } } | undefined)?.gateway?.routing;
  return typeof routing?.canonicalSlug === "string" ? routing.canonicalSlug : undefined;
}

async function generateCoreBrief(bundle: ResearchBundle, model: string) {
  const { output, providerMetadata } = await generateText({
    ...getBriefModelSettings(model),
    timeout: 60_000,
    output: Output.object({ schema: coreBriefSchema }),
    maxOutputTokens: 6144,
    instructions: `You are a concise market and tech briefing analyst.
Only use the provided headlines. Do not invent events, dates, prices, or quotes.
Prefer material news over rumor.

For each ticker:
- Return 3-5 short bullets (fewer is fine if coverage is thin). Each bullet ≤25 words.
- One bullet per story. An event, the reports about it, and the stock's reaction to it are ONE story: "Stock wavers after report on X deal", "Company is reportedly backing X" and "Stock rises as company backs X" become a single bullet that says what the company did, with the most factual headline as its source. Before answering, compare your bullets for each ticker and merge any that share the same deal, lawsuit, report, or result. Fewer bullets is better than repeats.
- Name who did it. When a headline mentions several companies, credit each action and number only to the company it gives it to: "Strategy buys 1,500 BTC as Strive adds 40 more" means Strategy bought 1,500 and Strive bought 40. Strategy and Strive are two different companies; write the first as "Strategy (formerly MicroStrategy)", never "a strategy firm".
- Do not name the news outlet ("per CNBC", "Bloomberg reports"); the source is linked beside the bullet.
- Say what happened. Never write that an announcement was "significant" or that something is "in focus" without saying what it was.
- Tag every bullet with exactly one flag, judged from the headline's facts and not its tone:
  - Actionable: something specific that has already happened or been officially announced to this company or asset: results, guidance, a signed deal, a product launch, a regulator or court decision, an index change
  - Watch: a pending or dated event, a price move of 5% or more, analyst rating or target changes, unconfirmed reports, large options bets, or policy affecting its industry
  - Noise: opinion, predictions, stock-picking, valuation takes, general remarks by executives, news mainly about another company, or a headline that does not say what happened
- Set sourceIndex to the [n] index of the best supporting headline for that ticker when possible.
- whyItMatters: one sentence (≤28 words) synthesizing why today's coverage matters for that name.
- overnightOpener: one sentence (≤28 words) ONLY when a headline describes overnight, pre-market, after-hours, or (for BTC) the last 24 hours of crypto trading. Otherwise null. Never write that context is missing or unavailable.

For each person:
- Read every item in that person's list before choosing. High-volume speakers often have many items — do not stop at the first one.
- Elon Musk and Donald Trump lists contain own posts when the section says so; otherwise they contain fallback news headlines. Choose up to TWO sourced remarks most likely to move stock or crypto prices (policy, regulation, tariffs, rates, company guidance, products, deals, Tesla/SpaceX/xAI, Bitcoin, etc.). Prefer two distinct topics. Always set sourceIndex. Do not present a news headline as an original social post.
- Everyone else: include them only if they themselves said, posted, or announced something in this window. Choose at most ONE item.
- Each item: one short sentence (what they said and why it could matter for markets). Do not round up several remarks into one item.
- If nothing they said is market-significant, return items: [] and summary exactly "None found". Do not stretch gossip, campaign color, or coverage that is merely about them.
- quote: copied word for word from the chosen post, or from words inside quotation marks in the chosen headline. Never use a headline's own wording as a quote. Otherwise return null.
- sourceIndex: the [n] index of the chosen post/headline.
- marketImpact: rate how likely the remark is to move a specific stock, sector, crypto, rates, or the broad market:
  - high: direct policy, tariff, rate, regulation, earnings, guidance, deal, product, or capital-spending news
  - medium: credible signal about an industry, company strategy, AI/chip demand, or crypto adoption
  - low: opinion or commentary with no clear market consequence
  - none: personal feuds, celebrities, sports, crime, justice, culture-war, or general politics without an economic angle
  Only high and medium items are shown, so do not inflate the rating to fill a slot.

Always include every requested ticker and person id.
Use null for optional fields when unavailable; never invent a quote or source index.
Return each person as { id, name, summary: null, quote: null, sourceIndex: null, items: [{ summary, quote, sourceIndex }] }.`,
    prompt: `Create today's brief from these sources collected at ${bundle.collectedAt}:
${formatSources(bundle)}

Return ticker ids exactly: ${TICKERS.map((t) => t.id).join(", ")}.
Tickers that may have overnightOpener: ${TICKERS.filter(isOvernightTicker).map((t) => t.id).join(", ")}.
Always use null for overnightOpener for: ${TICKERS.filter((t) => !isOvernightTicker(t)).map((t) => t.id).join(", ") || "(none)"}.
Return people ids exactly: ${PEOPLE.map((p) => p.id).join(", ")}.
Labels: ${TICKERS.map((t) => `${t.id}=${t.label}`).join("; ")}.
Names: ${PEOPLE.map((p) => `${p.id}=${p.name}`).join("; ")}.
    Person item limits: ${PEOPLE.map((p) => `${p.id}≤${personPickCount(p)}`).join("; ")}.`,
  });
  return { object: output, answeredBy: answeringModel(providerMetadata) ?? model };
}

const FLAG_STRENGTH: Record<BulletFlag, number> = { Noise: 0, Watch: 1, Actionable: 2 };

/** One bullet per story, keeping the stronger label when the model wrote a story up twice. */
function uniqueBullets(bullets: BriefBullet[], names: string[]): BriefBullet[] {
  const kept: BriefBullet[] = [];
  for (const bullet of bullets) {
    const index = kept.findIndex(
      (other) =>
        (bullet.sourceUrl !== undefined && other.sourceUrl === bullet.sourceUrl) ||
        isSameStory(other.text, bullet.text, names),
    );
    if (index === -1) kept.push(bullet);
    else if (FLAG_STRENGTH[bullet.flag] > FLAG_STRENGTH[kept[index].flag]) kept[index] = bullet;
  }
  return kept;
}

export function normalizeCore(
  object: z.infer<typeof coreBriefSchema>,
  bundle: ResearchBundle,
): {
  tickers: TickerBrief[];
  people: PersonBrief[];
} {
  const tickers = TICKERS.map((ticker) => {
    const found = object.tickers.find((t) => t.id === ticker.id);
    const sourceItems = bundle.tickers[ticker.id] ?? [];
    const unavailable = Boolean(bundle.feedErrors?.[ticker.id]);
    const names = tickerNames(ticker);
    const labeled = (sourceItems.length > 0 ? found?.bullets ?? [] : [])
      .map((b) => {
        const text = b.text.trim();
        if (!text) return null;
        const source = resolveSource(sourceItems, b.sourceIndex);
        return {
          text,
          flag: checkedFlag(b.flag, source.sourceTitle, names),
          ...source,
        } satisfies BriefBullet;
      })
      .filter((b): b is BriefBullet => Boolean(b));
    const bullets = uniqueBullets(labeled, names).slice(0, 5);

    let whyItMatters = "No recent coverage available.";
    // Empty when there is no real session headline; the page hides empty lines.
    let overnightOpener = "";
    if (unavailable) {
      whyItMatters = "Coverage could not be checked today.";
      overnightOpener = "Session headlines could not be checked today.";
    } else if (sourceItems.length > 0) {
      whyItMatters = found?.whyItMatters?.trim() || "Limited coverage in this window.";
      overnightOpener = meaningfulSessionContext(found?.overnightOpener);
    }

    return {
      id: ticker.id,
      label: ticker.label,
      bullets:
        bullets.length > 0
          ? bullets
          : [
              {
                text: unavailable ? "News feed unavailable today." : `No material headlines in the last ${bundle.windowHours} hours.`,
                flag: "Noise" as const,
              },
            ],
      whyItMatters,
      overnightOpener: isOvernightTicker(ticker) ? overnightOpener : "",
    };
  });

  const people = PEOPLE.flatMap((person) => {
    const sources = personSources(bundle, person);
    const found = object.people.find((p) => p.id === person.id);
    const rawItems =
      found?.items && found.items.length > 0
        ? found.items
        : found?.summary
          ? [
              {
                summary: found.summary,
                quote: found.quote,
                sourceIndex: found.sourceIndex,
                marketImpact: undefined,
              },
            ]
          : [];

    const items = rawItems
      .flatMap((item) => {
        const summary = item.summary?.trim() || "";
        if (!isMaterialPersonSummary(summary)) return [];
        // Gossip, crime, sports and culture-war remarks are scored low/none and dropped.
        if (item.marketImpact && !SHOWN_IMPACT.has(item.marketImpact)) return [];
        const source = resolveSource(sources, item.sourceIndex);
        if (!source.sourceUrl) return [];
        const next: PersonItem = { summary };
        const quote = verifiedQuote(item.quote, sources[item.sourceIndex!]);
        if (quote) next.quote = quote;
        if (source.sourceUrl) next.sourceUrl = source.sourceUrl;
        if (source.sourceName) next.sourceName = source.sourceName;
        return [next];
      })
      .slice(0, personPickCount(person));

    if (items.length === 0) return [];

    return [
      {
        id: person.id,
        name: person.name,
        items,
        summary: items[0].summary,
        quote: items[0].quote,
        sourceUrl: items[0].sourceUrl,
      } satisfies PersonBrief,
    ];
  });

  return { tickers, people };
}

/** Source headlines survive a model outage; no unsourced synthesis or quotes. */
export function fallbackCoreBrief(bundle: ResearchBundle): z.infer<typeof coreBriefSchema> {
  return {
    tickers: TICKERS.map((ticker) => ({
      id: ticker.id,
      label: ticker.label,
      bullets: (bundle.tickers[ticker.id] ?? []).slice(0, 5).map((item, sourceIndex) => ({
        text: item.title,
        flag: "Watch" as const,
        sourceIndex,
      })),
      whyItMatters: "AI summary unavailable; showing source headlines.",
      overnightOpener: "AI session summary unavailable; see the source headlines.",
    })),
    people: [],
  };
}

function mapEarningsCalendar(bundle: ResearchBundle): EarningsEvent[] {
  const events: EarningsEvent[] = [];
  for (const entry of bundle.earnings) {
    const ticker = TICKERS.find((t) => t.id === entry.tickerId);
    if (!ticker) continue;
    if (!entry.previousDate && !entry.nextDate) continue;
    events.push({
      tickerId: ticker.id,
      label: ticker.label,
      previousDate: entry.previousDate,
      nextDate: entry.nextDate,
      nextConfirmed: entry.nextConfirmed,
      ...(entry.nextTiming ? { nextTiming: entry.nextTiming } : {}),
    });
  }
  return events;
}

export async function generateDailyBrief(
  bundle: ResearchBundle,
  previous: BriefSnapshot | null = null,
): Promise<DailyBrief> {
  const model = getModel();

  const [coreResult, trends, whales, valuation] = await Promise.all([
    generateCoreBrief(bundle, model)
      .then(({ object, answeredBy }) => ({ object, answeredBy, failed: false }))
      .catch((error) => {
        console.warn("brief: AI summary failed; using source headlines", error);
        return { object: fallbackCoreBrief(bundle), answeredBy: model, failed: true };
      }),
    buildBriefTrends(bundle),
    buildWhaleBrief(bundle.whales),
    annotateValuation(bundle.valuation ?? []),
  ]);

  const core = normalizeCore(coreResult.object, bundle);

  const sentiment = bundle.sentiment ?? {
    collectedAt: bundle.collectedAt,
    meters: [],
    tickers: [],
    valueDial:
      "Sentiment meters are unavailable today.",
  };

  return {
    model: coreResult.answeredBy,
    windowHours: bundle.windowHours,
    generatedAt: new Date().toISOString(),
    trends,
    reddit: bundle.reddit ?? [],
    sites: bundle.sites ?? [],
    gcpBilling: bundle.gcpBilling ?? null,
    sentiment,
    insiders: bundle.insiders ?? emptyInsiderBrief("Insider trades were not collected"),
    whales,
    valuation,
    hasPreviousBrief: Boolean(previous),
    tickers: core.tickers,
    people: core.people,
    peopleUnavailable: PEOPLE.filter(
      (person) => coreResult.failed || bundle.feedErrors?.[person.id],
    ).map((person) => person.id),
    earningsCalendar: mapEarningsCalendar(bundle),
    earningsUnavailable: bundle.earningsFailed ?? [],
  };
}
