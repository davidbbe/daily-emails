import assert from "node:assert/strict";
import test from "node:test";
import { generateDailyBrief } from "@/lib/brief";
import { clarifyCompanies } from "@/lib/company-names";
import { buildBriefTrends } from "@/lib/trends";
import { researchFixture } from "./fixtures";

const NAME = "Strategy (the company formerly named MicroStrategy)";

test("the company Strategy is spelled out for the model", () => {
  const cases: Array<[string, string]> = [
    ["Strategy buys 1,500 BTC, lifting bitcoin treasury holdings to 855,000 as Strive adds 40 more", `${NAME} buys 1,500 BTC, lifting bitcoin treasury holdings to 855,000 as Strive adds 40 more`],
    ["Bitcoin slips as Strategy sells shares", `Bitcoin slips as ${NAME} sells shares`],
    ["Strategy’s bitcoin stack is under water", `${NAME}’s bitcoin stack is under water`],
    ["Bitcoin Falls After Strategy Sells $1B in Shares", `Bitcoin Falls After ${NAME} Sells $1B in Shares`],
    ["Why Strategy stock fell today", `Why ${NAME} stock fell today`],
  ];
  for (const [headline, expected] of cases) assert.equal(clarifyCompanies(headline), expected);
});

test("the ordinary word strategy, and headlines that already say MicroStrategy, are unchanged", () => {
  for (const headline of [
    "Bitcoin Treasury Strategy Backfires? South Korea’s Bitmax Plans $26M BTC Exit",
    "Tesla's Pricing Strategy Is Working",
    "Buffett's Strategy stock picks for 2027",
    "Micron outlines new strategy",
    "The Bitcoin Strategy Is Under Pressure",
    "Our Strategy for 2027",
    "MicroStrategy Buys More Bitcoin Even With Crypto Headed for First Back-to-Back Annual Loss",
    "Strategy (MicroStrategy) buys 1,500 BTC",
  ]) assert.equal(clarifyCompanies(headline), headline);
});

/** Answers every AI call offline, the way the Gateway would. */
function mockGateway(t: import("node:test").TestContext, answer: (properties: Record<string, unknown>, prompt: string) => unknown, servedBy: string) {
  const saved = { key: process.env.AI_GATEWAY_API_KEY, model: process.env.AI_MODEL };
  process.env.AI_GATEWAY_API_KEY = "offline-test-key";
  delete process.env.AI_MODEL;
  t.after(() => {
    if (saved.key === undefined) delete process.env.AI_GATEWAY_API_KEY; else process.env.AI_GATEWAY_API_KEY = saved.key;
    if (saved.model === undefined) delete process.env.AI_MODEL; else process.env.AI_MODEL = saved.model;
  });
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return Response.json({
      content: [{ type: "text", text: JSON.stringify(answer(body.responseFormat.schema.properties, JSON.stringify(body.prompt))) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      warnings: [],
      providerMetadata: { gateway: { routing: { canonicalSlug: servedBy } } },
    });
  });
}

test("Thailand trends keep their English text when the group is labelled with an item id", async (t) => {
  const research = researchFixture();
  research.trends = { us: [], thailand: [{ title: "น้ำมัน", approxTraffic: "10K+", trafficScore: 10000 }] };
  mockGateway(t, () => ({ regions: [{ id: "thailand:0", items: [{ id: "thailand:0", titleEn: "Oil prices", newsTitleEn: null, descriptionEn: "People are checking tomorrow's pump prices." }] }] }), "openai/gpt-5.2");
  const thailand = (await buildBriefTrends(research)).regions.find((region) => region.id === "thailand");
  assert.equal(thailand?.items[0].titleEn, "Oil prices");
  assert.equal(thailand?.items[0].descriptionEn, "People are checking tomorrow's pump prices.");
});

test("the model reads the clarified headline, readers get the original, and the footer names the model that answered", async (t) => {
  const research = researchFixture();
  const title = "Strategy buys 1,500 BTC as Strive adds 40 more";
  research.trends = { us: [], thailand: [] };
  research.valuation = [];
  research.tickers.BTC = [{ title, link: "https://example.com/btc", publishedAt: research.collectedAt }];
  let corePrompt = "";
  mockGateway(t, (properties, prompt) => {
    if (!properties.tickers) return { briefing: "", themes: [], watchlist: [] };
    corePrompt = prompt;
    return { tickers: [{ id: "BTC", label: "Bitcoin", bullets: [{ text: "Strategy bought 1,500 BTC.", flag: "Actionable", sourceIndex: 0 }], whyItMatters: "x", overnightOpener: null }], people: [] };
  }, "google/gemini-2.5-flash");
  const brief = await generateDailyBrief(research);
  assert.ok(corePrompt.includes(`${NAME} buys 1,500 BTC as Strive adds 40 more`));
  assert.equal(brief.tickers.find((ticker) => ticker.id === "BTC")?.bullets[0].sourceTitle, title);
  assert.equal(brief.model, "google/gemini-2.5-flash");
});
