import assert from "node:assert/strict";
import test from "node:test";
import Parser from "rss-parser";
import { fallbackCoreBrief, generateDailyBrief, normalizeCore, personSources } from "@/lib/brief";
import { parseTrafficScore, collectNewsFeeds } from "@/lib/research";
import { collectRedditTops } from "@/lib/reddit";
import { computeRsi14 } from "@/lib/sentiment";
import { PEOPLE, TICKERS } from "@/lib/config";
import { researchFixture } from "./fixtures";

test("traffic labels retain their magnitude and decimals", () => {
  for (const [label, expected] of [["200K+", 200_000], ["1.5M+", 1_500_000], ["1,000+", 1000], ["2B", 2e9], ["—", 0]] as const) {
    assert.equal(parseTrafficScore(label), expected);
  }
});

test("flat closes produce neutral RSI, rising/falling closes keep their extremes", () => {
  assert.equal(computeRsi14(Array(30).fill(10)), 50);
  assert.equal(computeRsi14(Array.from({ length: 30 }, (_, i) => i + 1)), 100);
  assert.equal(computeRsi14(Array.from({ length: 30 }, (_, i) => 30 - i)), 0);
  assert.equal(computeRsi14([1, 2]), null);
});

test("failed feeds cannot become invented headlines or a quiet-session claim", () => {
  const research = researchFixture();
  research.feedErrors = { TSLA: "timeout" };
  const object = fallbackCoreBrief(research);
  object.tickers[0].bullets = [{ text: "Invented catalyst", flag: "Actionable", sourceIndex: 0 }];
  object.tickers[0].overnightOpener = "Quiet overnight";
  const core = normalizeCore(object, research);
  assert.equal(core.tickers[0].bullets[0].text, "News feed unavailable today.");
  assert.match(core.tickers[0].overnightOpener, /could not be checked/);
  assert.equal(core.tickers.length, TICKERS.length);
});

test("fallback retains original headlines with working source links", () => {
  const research = researchFixture();
  research.tickers.TSLA = [{ title: "Real sourced headline", link: "https://example.com/news", publishedAt: research.collectedAt, source: "Publisher" }];
  const core = normalizeCore(fallbackCoreBrief(research), research);
  assert.equal(core.tickers[0].bullets[0].text, "Real sourced headline");
  assert.equal(core.tickers[0].bullets[0].sourceUrl, "https://example.com/news");
  assert.deepEqual(core.people, []);
});

test("person remarks require a valid source index", () => {
  const research = researchFixture();
  research.people.musk = [{ title: "Sourced post", link: "https://example.com/post", publishedAt: research.collectedAt, source: "X" }];
  const object = fallbackCoreBrief(research);
  object.people = [{ id: "musk", name: "Elon Musk", summary: undefined, quote: undefined, sourceIndex: undefined, items: [{ summary: "Unsupported", quote: undefined, sourceIndex: 50, marketImpact: "high" }, { summary: "Supported", quote: undefined, sourceIndex: 0, marketImpact: "high" }] }];
  assert.deepEqual(normalizeCore(object, research).people[0].items, [{ summary: "Supported", sourceUrl: "https://example.com/post", sourceName: "X" }]);
});

test("person remarks rated low or no market impact are dropped", () => {
  const research = researchFixture();
  research.people.musk = [
    { title: "Feud post", link: "https://example.com/feud", publishedAt: research.collectedAt, source: "X" },
    { title: "Tariff post", link: "https://example.com/tariff", publishedAt: research.collectedAt, source: "X" },
  ];
  research.people.trump = [{ title: "Crime post", link: "https://example.com/crime", publishedAt: research.collectedAt, source: "Truth Social" }];
  const object = fallbackCoreBrief(research);
  object.people = [
    { id: "musk", name: "Elon Musk", summary: undefined, quote: undefined, sourceIndex: undefined, items: [
      { summary: "Called an athlete a hypocrite.", quote: undefined, sourceIndex: 0, marketImpact: "none" },
      { summary: "Backed new auto tariffs.", quote: undefined, sourceIndex: 1, marketImpact: "medium" },
    ] },
    { id: "trump", name: "Donald Trump", summary: undefined, quote: undefined, sourceIndex: undefined, items: [
      { summary: "Announced an execution.", quote: undefined, sourceIndex: 0, marketImpact: "low" },
    ] },
  ];
  const people = normalizeCore(object, research).people;
  assert.deepEqual(people.map((person) => person.id), ["musk"]);
  assert.deepEqual(people[0].items.map((item) => item.summary), ["Backed new auto tariffs."]);
});

test("coverage about a person cannot be shown as something they said", () => {
  const research = researchFixture();
  const item = (title: string) => ({ title, link: `https://example.com/${title.length}`, publishedAt: research.collectedAt, source: "Reuters" });
  research.people.huang = [
    item("Chuck Schumer urges Nvidia CEO Jensen Huang to resign"),
    item("Jensen Huang tells Nvidia staff ‘I let you down’"),
  ];
  assert.deepEqual(personSources(research, PEOPLE.find((person) => person.id === "huang")!).map((source) => source.title), [research.people.huang[1].title]);
  const object = fallbackCoreBrief(research);
  const remark = (quote: string, sourceIndex: number) => ({ id: "huang", name: "Jensen Huang", summary: undefined, quote: undefined, sourceIndex: undefined, items: [{ summary: "Huang apologized to staff.", quote, sourceIndex, marketImpact: "high" as const }] });
  object.people = [remark("I let you down", 0)];
  assert.equal(normalizeCore(object, research).people[0].items[0].quote, "I let you down");
  object.people = [remark("Chuck Schumer urges Nvidia CEO", 0)];
  assert.equal(normalizeCore(object, research).people[0].items[0].quote, undefined);
  object.people = [remark("I let you down", 1)];
  assert.deepEqual(normalizeCore(object, research).people, []);
});

test("one failed RSS feed does not abort collection of other headlines", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 403 }));
  t.mock.method(Parser.prototype, "parseURL", async (url: string) => {
    if (decodeURIComponent(url).includes("TSLA")) throw new Error("feed failed");
    return { items: [{ title: "Available news", link: "https://example.com/news", isoDate: new Date().toISOString() }] };
  });
  const research = await collectNewsFeeds();
  assert.deepEqual(research.tickers.TSLA, []);
  assert.equal(research.feedErrors?.TSLA, "feed failed");
  assert.equal(research.tickers.MU[0].title, "Available news");
  assert.equal(research.people.huang[0].title, "Available news");
});

test("Reddit stops rate-limit waits at its collection deadline", async (t) => {
  t.mock.method(console, "warn", () => {});
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("", { status: 429, headers: { "retry-after": "3600" } });
  });
  const started = Date.now();
  const result = await collectRedditTops(5_000);
  assert.ok(Date.now() - started < 1000);
  assert.equal(calls, 4);
  assert.equal(result.length, 4);
  assert.ok(result.every((feed) => feed.posts.length === 0 && feed.unavailable));
});

test("a Reddit archive that answers without any posts is reported as an outage", async (t) => {
  t.mock.method(console, "warn", () => {});
  const old = { id: "old1", title: "Old post", score: 9, created_utc: Date.now() / 1000 - 5 * 86_400 };
  let reply: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json(reply));
  for (reply of [{ data: [] }, { data: null, error: "Technical difficulties" }, { data: [old] }]) {
    assert.ok((await collectRedditTops(5_000)).every((feed) => feed.unavailable), JSON.stringify(reply));
  }
});

test("one quiet subreddit is not an outage when the others have posts", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const subreddit = new URL(String(input)).searchParams.get("subreddit");
    const post = { id: "a1", title: "A post", created_utc: Date.now() / 1000 - 60, url: "https://i.redd.it/a.jpeg" };
    return Response.json({ data: subreddit === "CursedAI" ? [] : [post] });
  });
  const result = await collectRedditTops(5_000);
  assert.ok(result.every((feed) => !feed.unavailable));
  assert.equal(result.find((feed) => feed.id === "CursedAI")?.posts.length, 0);
});

test("a failed later archive page keeps earlier posts, and galleries get a preview", async (t) => {
  t.mock.method(console, "warn", () => {});
  const now = Date.now() / 1000;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/ids")) {
      return Response.json({
        data: [{
          id: "gallery1",
          url: "https://www.reddit.com/gallery/gallery1",
          gallery_data: { items: [{ media_id: "abc" }] },
          media_metadata: {
            abc: { status: "valid", p: [{ u: "https://preview.redd.it/door.jpeg?width=640", x: 640 }] },
          },
        }],
      });
    }
    const subreddit = url.searchParams.get("subreddit");
    if (subreddit === "pics" && !url.searchParams.get("before")) {
      const posts = Array.from({ length: 100 }, (_, index) => ({
        id: index === 0 ? "gallery1" : `pic${index}`,
        title: index === 0 ? "Washing machine door" : `Photo ${index}`,
        score: index === 0 ? 11_000 : 10,
        created_utc: now - 120 - index,
        url: index === 0 ? "https://www.reddit.com/gallery/gallery1" : `https://i.redd.it/pic${index}.jpeg`,
      }));
      return Response.json({ data: posts });
    }
    if (subreddit === "pics") return new Response("", { status: 429, headers: { "retry-after": "3600" } });
    if (subreddit === "generativeAI") return new Response("", { status: 429, headers: { "retry-after": "3600" } });
    return Response.json({
      data: [{
        id: `${subreddit}1`,
        title: `${subreddit} post`,
        score: 4,
        created_utc: now - 90,
        url: `https://i.redd.it/${subreddit}.jpeg`,
      }],
    });
  });
  const started = Date.now();
  const result = await collectRedditTops(5_000);
  assert.ok(Date.now() - started < 1000);
  const pics = result.find((feed) => feed.id === "pics");
  assert.equal(pics?.posts[0]?.title, "Washing machine door");
  assert.equal(pics?.posts[0]?.thumbnail, "https://preview.redd.it/door.jpeg?width=640");
  assert.equal(result.find((feed) => feed.id === "generativeAI")?.unavailable, true);
  assert.equal(pics?.unavailable, undefined);
  assert.equal(result.find((feed) => feed.id === "CursedAI")?.posts.length, 1);
  assert.equal(result.find((feed) => feed.id === "aiArt")?.posts[0]?.thumbnail, "https://i.redd.it/aiArt.jpeg");
});

test("AI outage still produces a complete source-based brief", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ error: "offline" }), { status: 400, headers: { "Content-Type": "application/json" } }));
  const oldKey = process.env.AI_GATEWAY_API_KEY;
  process.env.AI_GATEWAY_API_KEY = "offline-test-key";
  t.after(() => { if (oldKey === undefined) delete process.env.AI_GATEWAY_API_KEY; else process.env.AI_GATEWAY_API_KEY = oldKey; });
  const research = researchFixture();
  research.tickers.TSLA = [{ title: "Available headline", link: "https://example.com/news", publishedAt: research.collectedAt }];
  const brief = await generateDailyBrief(research);
  assert.equal(brief.tickers.length, TICKERS.length);
  assert.equal(brief.tickers[0].bullets[0].text, "Available headline");
  assert.equal(brief.peopleUnavailable?.length, PEOPLE.length);
});

test("all five structured AI calls validate and enrich the daily brief", async (t) => {
  const oldKey = process.env.AI_GATEWAY_API_KEY;
  const oldModel = process.env.AI_MODEL;
  process.env.AI_GATEWAY_API_KEY = "offline-test-key";
  delete process.env.AI_MODEL;
  t.after(() => {
    if (oldKey === undefined) delete process.env.AI_GATEWAY_API_KEY; else process.env.AI_GATEWAY_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = oldModel;
  });
  const research = researchFixture();
  research.tickers.TSLA = [{ title: "Sourced catalyst", link: "https://example.com/news", publishedAt: research.collectedAt }];
  research.people.musk = [{ title: "Own post", link: "https://example.com/post", publishedAt: research.collectedAt, source: "X" }];
  research.trends.us = [{ title: "黄金", approxTraffic: "100K+", trafficScore: 100000 }];
  research.trends.thailand = [{ title: "ทองคำ", newsTitle: "ราคาทองวันนี้", approxTraffic: "100K+", trafficScore: 100000 }];
  research.valuation = [{ tickerId: "TSLA", quoteSymbol: "TSLA", pe: 20, sourceUrl: "https://example.com/value" }];
  research.whales.clusterBuys = [{ ticker: "TSLA", name: "Tesla", buyerCount: 3 }];
  const kinds = new Set<string>();
  function assertStrictSchema(schema: { type?: string; properties?: Record<string, unknown>; required?: string[]; items?: unknown; anyOf?: unknown[] }) {
    if (schema.properties) {
      assert.deepEqual([...(schema.required ?? [])].sort(), Object.keys(schema.properties).sort());
      for (const property of Object.values(schema.properties)) assertStrictSchema(property as typeof schema);
    }
    if (schema.items) assertStrictSchema(schema.items as typeof schema);
    for (const option of schema.anyOf ?? []) assertStrictSchema(option as typeof schema);
  }
  t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init: RequestInit) => {
    assert.ok(init.signal);
    assert.equal(new Headers(init.headers).get("ai-language-model-id"), "openai/gpt-5.2");
    const body = JSON.parse(String(init.body));
    assert.equal(body.reasoning, "low");
    assert.deepEqual(body.providerOptions, { gateway: { models: ["google/gemini-2.5-flash"] }, google: { thinkingConfig: { thinkingBudget: 0 } } });
    assertStrictSchema(body.responseFormat.schema);
    const properties = body.responseFormat.schema.properties;
    let object: unknown;
    if (properties.tickers) {
      kinds.add("core");
      object = { tickers: [{ id: "TSLA", label: "Tesla", bullets: [{ text: "Sourced catalyst", flag: "Watch", sourceIndex: 0 }], whyItMatters: "A catalyst.", overnightOpener: "Session context." }], people: [{ id: "musk", name: "Elon Musk", summary: null, quote: null, sourceIndex: null, items: [{ summary: "A sourced remark.", quote: null, sourceIndex: 0, marketImpact: "High" }, { summary: "An unsupported remark.", quote: null, sourceIndex: null, marketImpact: "medium" }, { summary: "An unrated remark.", quote: null, sourceIndex: 0, marketImpact: "moderate" }] }] };
    } else if (properties.items) {
      kinds.add("us"); object = { items: [{ id: "us:0", titleEn: "Gold", newsTitleEn: null }] };
    } else if (properties.regions) {
      kinds.add("thailand"); object = { regions: [{ id: "thailand", items: [{ id: "thailand:0", titleEn: "Gold", newsTitleEn: "Gold price today", descriptionEn: "Gold searches are rising." }] }] };
    } else if (properties.notes) {
      kinds.add("valuation"); object = { notes: [{ tickerId: "TSLA", note: "Multiples look fair." }] };
    } else {
      kinds.add("whales"); object = { briefing: "Three funds added Tesla.", themes: [], watchlist: [{ tickerId: "TSLA", note: "Three disclosed buyers." }] };
    }
    return Response.json({ content: [{ type: "text", text: JSON.stringify(object) }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } } });
  });
  const brief = await generateDailyBrief(research);
  assert.equal(kinds.size, 5);
  assert.equal(brief.model, "openai/gpt-5.2");
  assert.equal(brief.people[0].items[0].sourceUrl, "https://example.com/post");
  // "High" is accepted despite its case; an unrecognized rating is dropped, not a schema failure.
  assert.equal(brief.people[0].items.length, 1);
  assert.equal(brief.people[0].items[0].summary, "A sourced remark.");
  assert.equal(brief.people[0].items[0].quote, undefined);
  assert.equal(brief.tickers[0].bullets[0].sourceUrl, "https://example.com/news");
  assert.equal(brief.valuation[0].valueInvestorNote, "Multiples look fair.");
  assert.equal(brief.whales.briefing, "Three funds added Tesla.");
  assert.deepEqual(brief.trends.crossRegion, ["Gold"]);
  assert.equal(brief.trends.regions.find((region) => region.id === "thailand")?.items[0].newsTitleEn, "Gold price today");
  assert.deepEqual(brief.peopleUnavailable, []);
});

test("Gemini model override preserves disabled thinking for the brief", async (t) => {
  const oldKey = process.env.AI_GATEWAY_API_KEY;
  const oldModel = process.env.AI_MODEL;
  process.env.AI_GATEWAY_API_KEY = "offline-test-key";
  process.env.AI_MODEL = "google/gemini-2.5-flash";
  t.after(() => {
    if (oldKey === undefined) delete process.env.AI_GATEWAY_API_KEY; else process.env.AI_GATEWAY_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = oldModel;
  });
  t.mock.method(console, "warn", () => {});
  const requests: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init: RequestInit) => {
    requests.push({ headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return Response.json({ error: "offline" }, { status: 400 });
  });
  const brief = await generateDailyBrief(researchFixture());
  assert.equal(brief.model, "google/gemini-2.5-flash");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("ai-language-model-id"), "google/gemini-2.5-flash");
  assert.equal(requests[0].body.reasoning, undefined);
  assert.deepEqual(requests[0].body.providerOptions, { google: { thinkingConfig: { thinkingBudget: 0 } } });
  assert.equal(brief.tickers.length, TICKERS.length);
});
