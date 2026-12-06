import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { hideDurableStores, operationsFixture } from "./fixtures";

// Give persistence a private temporary directory; never touch real local caches.
const originalCwd = process.cwd();
const workspace = await mkdtemp(path.join(tmpdir(), "daily-emails-usage-"));
process.chdir(workspace);
const { collectResendQuota } = await import("@/lib/usage");
const { renderOperationsHtml, renderOperationsText } = await import("@/lib/email");
after(async () => { process.chdir(originalCwd); await rm(workspace, { recursive: true, force: true }); });
const cachePath = path.join(workspace, ".data/resend-usage.json");
const now = new Date("2026-10-03T09:00:00Z");
const windows = {
  daily: { used: 12, limit: 100, resets_at: "2026-10-04T00:00:00Z" },
  monthly: { used: 1800, limit: 3000, resets_at: "2026-11-01T00:00:00Z" },
};

async function setup(t: TestContext) {
  const oldEnv = { ...process.env };
  t.after(() => { process.env = oldEnv; });
  process.env.RESEND_API_KEY = "offline-full-access-key";
  delete process.env.RESEND_USAGE_API_KEY;
  for (const key of ["VERCEL", "AWS_LAMBDA_FUNCTION_NAME"]) delete process.env[key];
  hideDurableStores();
  t.mock.method(console, "warn", () => {});
  await rm(cachePath, { force: true });
}

async function cache(payload: unknown) {
  await mkdir(path.dirname(cachePath), { recursive: true });
  await writeFile(cachePath, JSON.stringify(payload));
}

test("Resend GET /usage reads provider limits and persists dated reset times", async (t) => {
  await setup(t);
  process.env.RESEND_DAILY_LIMIT = "1"; // Old free-plan overrides must not affect provider readings.
  process.env.RESEND_MONTHLY_LIMIT = "2";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) => {
    assert.equal(String(input), "https://api.resend.com/usage");
    assert.equal(init.method ?? "GET", "GET");
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer offline-full-access-key");
    assert.ok(init.signal);
    return Response.json({ emails: windows });
  });
  const metrics = await collectResendQuota(now);
  assert.equal(metrics[0].used, 12);
  assert.equal(metrics[0].limit, 100);
  assert.equal(metrics[1].percent, 60);
  assert.match(metrics[0].detail, /sent \+ received/);
  assert.match(metrics[0].detail, /observed 3 Oct 2026/);
  assert.match(metrics[0].detail, /before both daily emails are sent/);
  assert.deepEqual(JSON.parse(await readFile(cachePath, "utf8")), { updatedAt: now.toISOString(), ...windows });
});

test("cached daily and monthly counters expire separately exactly at reset", async (t) => {
  await setup(t);
  await cache({ updatedAt: now.toISOString(), ...windows });
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  const current = await collectResendQuota(new Date("2026-10-03T23:59:59Z"));
  assert.ok(current.every((m) => m.available));
  assert.match(current[0].detail, /cached 3 Oct 2026/);
  const nextDay = await collectResendQuota(new Date(windows.daily.resets_at));
  assert.equal(nextDay[0].available, false);
  assert.match(nextDay[0].detail, /expired/);
  assert.equal(nextDay[1].available, true);
  const nextMonth = await collectResendQuota(new Date(windows.monthly.resets_at));
  assert.ok(nextMonth.every((m) => !m.available));
  const usage = { collectedAt: now.toISOString(), thresholdPercent: 50, metrics: nextMonth, watch: [] };
  assert.match(renderOperationsText({ ...operationsFixture(), usage }), /Some usage readings are unavailable/);
  assert.doesNotMatch(renderOperationsHtml({ ...operationsFixture(), usage }), /All tracked quotas.*under/);
});

test("Resend usage uses a separate full-access key and explains restricted-key failures", async (t) => {
  await setup(t);
  process.env.RESEND_API_KEY = "offline-send-only-key";
  process.env.RESEND_USAGE_API_KEY = " offline-usage-key ";
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer offline-usage-key");
    return Response.json({ emails: windows });
  });
  assert.ok((await collectResendQuota(now)).every(m => m.available));
  assert.equal(process.env.RESEND_API_KEY, "offline-send-only-key");
  await rm(cachePath, { force: true });
  t.mock.method(globalThis, "fetch", async () => Response.json({ name: "restricted_api_key", message: "This API key is restricted to only send emails" }, { status: 401 }));
  const metrics = await collectResendQuota(now);
  assert.ok(metrics.every(m => !m.available));
  assert.match(metrics[0].detail, /full-access key.*RESEND_USAGE_API_KEY/);
  await cache({ updatedAt: now.toISOString(), ...windows });
  const cached = await collectResendQuota(now);
  assert.equal(cached[0].source, "cached");
  assert.match(cached[0].detail, /Live refresh failed:.*full-access key/);
});

test("an uncapped Resend plan renders No cap without a fake usage percentage", async (t) => {
  await setup(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ emails: { ...windows, daily: { ...windows.daily, limit: null } } }));
  const metrics = await collectResendQuota(now);
  assert.equal(metrics[0].limit, null);
  assert.equal(metrics[0].available, true);
  assert.equal(metrics[0].percent, 0);
  const usage = { collectedAt: now.toISOString(), thresholdPercent: 50, metrics: [metrics[0]], watch: [] };
  assert.match(renderOperationsHtml({ ...operationsFixture(), usage }), /No cap/);
  const text = renderOperationsText({ ...operationsFixture(), usage });
  assert.match(text, /No cap/);
  assert.doesNotMatch(text, /Resend daily emails:.*\(0%\)/);
});

test("invalid live data falls back to validated cache; legacy and future caches are not current readings", async (t) => {
  await setup(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ emails: { ...windows, daily: { ...windows.daily, used: -2 } } }));
  await cache({ updatedAt: now.toISOString(), ...windows });
  assert.match((await collectResendQuota(now))[0].detail, /cached/);
  await cache({ updatedAt: now.toISOString(), dailyUsed: 2, monthlyUsed: 200 });
  assert.ok((await collectResendQuota(now)).every((m) => !m.available));
  await cache({ updatedAt: "2026-10-04T09:00:00Z", ...windows });
  assert.ok((await collectResendQuota(now)).every((m) => !m.available));
});

test("live Resend usage survives a cache write failure", async (t) => {
  await setup(t);
  await mkdir(cachePath);
  t.after(async () => { await rm(cachePath, { recursive: true, force: true }); });
  t.mock.method(globalThis, "fetch", async () => Response.json({ emails: windows }));
  assert.ok((await collectResendQuota(now)).every((m) => m.available));
});

const { collectPlatformUsage, parsePlatformUsageCache, collectAiGateway, collectTeamBlobStorage } = await import("@/lib/usage");

const blobStores = [
  { id: "one", name: "photos", type: "blob", size: 40_000_000, count: 20, totalConnectedProjects: 1, projectsMetadata: [{ projectId: "a", name: "Restaurant <Roulette>" }], access: "public", region: "iad1", status: "available", secrets: { token: "must-not-render" } },
  { id: "two", name: "shared", type: "blob", size: 10_000_000, count: 5, totalConnectedProjects: 2, projectsMetadata: [{ projectId: "a", name: "Restaurant <Roulette>" }, { projectId: "b", name: "Cards" }] },
  { id: "three", name: "cards", type: "blob", size: 20_000_000, count: 10, totalConnectedProjects: 1, projectsMetadata: [{ projectId: "b", name: "Cards" }] },
  { id: "integration", name: "Database", type: "integration", size: 999_000_000 },
];

test("team Blob snapshot counts each store once, preserves shared connections and excludes integrations and secrets", async t => {
  await platformSetup(t);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/v1/storage/stores");
    assert.equal(url.searchParams.get("teamId"), "offline-team");
    assert.equal(init.method, "GET");
    assert.ok(init.signal);
    return Response.json({ stores: blobStores });
  });
  const snapshot = await collectTeamBlobStorage(now);
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.totalBytes, 70_000_000);
  assert.equal(snapshot.totalObjects, 35);
  assert.equal(snapshot.stores.length, 3);
  assert.equal(snapshot.stores.find(s => s.id === "two")?.projects.length, 2);
  assert.doesNotMatch(JSON.stringify(snapshot), /must-not-render|secrets/);
  const report = operationsFixture();
  report.usage.blobStorage = snapshot;
  for (const rendered of [renderOperationsHtml(report), renderOperationsText(report)]) {
    for (const detail of ["Hobby allowance", "1 GB", "70.00 MB", "35 objects", "40.00 MB", "20.00 MB", "10.00 MB", "Shared:"]) assert.ok(rendered.includes(detail), detail);
    assert.doesNotMatch(rendered, /must-not-render|secrets/);
    assert.doesNotMatch(rendered, /% of total|Project breakdown uses connected stores|connected store|Snapshot only|Hobby free plan:|Remaining storage allowance/);
  }
  assert.match(renderOperationsHtml(report), /Restaurant &lt;Roulette&gt;/);
});

test("missing store measurements preserve known rows but never fabricate team totals or project ownership", async t => {
  await platformSetup(t);
  t.mock.method(globalThis, "fetch", async () => Response.json({ stores: [blobStores[0], { ...blobStores[1], size: undefined, count: undefined, totalConnectedProjects: 3 }] }));
  const snapshot = await collectTeamBlobStorage(now);
  assert.equal(snapshot.available, true);
  assert.equal(snapshot.totalBytes, null);
  assert.equal(snapshot.totalObjects, null);
  assert.equal(snapshot.stores[1].connectionsComplete, false);
  const report = operationsFixture(); report.usage.blobStorage = snapshot;
  for (const rendered of [renderOperationsHtml(report), renderOperationsText(report)]) {
    assert.match(rendered, /[Oo]ne or more store sizes missing/);
    assert.match(rendered, /Project attribution unavailable/);
    assert.match(rendered, /40.00 MB/);
    assert.doesNotMatch(rendered, /% of total/);
  }
});

test("invalid, duplicate, paginated and failed Blob inventories do not masquerade as an empty team", async t => {
  await platformSetup(t);
  for (const payload of [{ stores: [{ ...blobStores[0], size: -1 }] }, { stores: [blobStores[0], blobStores[0]] }, { stores: blobStores, pagination: { next: "more" } }, {}]) {
    t.mock.method(globalThis, "fetch", async () => Response.json(payload));
    const snapshot = await collectTeamBlobStorage(now);
    assert.equal(snapshot.available, false); assert.equal(snapshot.totalBytes, null);
    const report = operationsFixture(); report.usage.blobStorage = snapshot;
    assert.match(renderOperationsHtml(report), /Team storage breakdown unavailable/);
  }
  t.mock.method(globalThis, "fetch", async () => new Response("secret response body", { status: 403 }));
  const failed = await collectTeamBlobStorage(now);
  assert.equal(failed.available, false); assert.doesNotMatch(failed.detail, /secret response body/);
  t.mock.method(globalThis, "fetch", async () => Response.json({ stores: [] }));
  const empty = await collectTeamBlobStorage(now);
  assert.equal(empty.available, true); assert.equal(empty.totalBytes, 0); assert.equal(empty.totalObjects, 0);
});

test("Blob allowance is labeled a reference for another or unknown plan", () => {
  const report = operationsFixture();
  const average = report.usage.metrics.find(m => m.id === "blob-team-storage")!;
  average.limit = null; average.limitBasis = "unknown";
  for (const rendered of [renderOperationsHtml(report), renderOperationsText(report)]) {
    assert.match(rendered, /Hobby reference/);
    assert.doesNotMatch(rendered, /Remaining storage allowance/);
  }
});
const totals: Record<string, number> = {
  fast_data_transfer: 300, edge_requests: 120, function_invocations: 30,
  blob_simple_operations: 2681, blob_advanced_operations: 1362,
  blob_storage_size: 74_040_845, blob_data_transfer: 113_739_797,
};
function meter(body: Record<string, unknown>) {
  return { metric: { slug: body.metric }, from: body.from, to: body.to,
    queriedAt: body.to, filterBy: {}, results: { format: "scalar", totalValue: totals[String(body.metric)] } };
}
async function platformSetup(t: TestContext) {
  await setup(t);
  process.env.VERCEL_TOKEN = "offline-token";
  process.env.VERCEL_TEAM_ID = "offline-team";
}
test("Vercel dashboard meters use an exact rolling 30 days including today", async t => {
  await platformSetup(t);
  for (const at of [now, new Date("2026-11-01T00:01:23.456Z"), new Date("2026-10-04T09:00:00Z")]) {
    const seen: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/teams/")) return Response.json({ billing: { plan: "hobby" } });
      assert.equal(url.pathname, "/v1/usage-metrics/query");
      assert.equal(url.searchParams.get("teamId"), "offline-team");
      assert.equal(init.method, "POST"); // Read-only queries; no email or provider mutations.
      const body = JSON.parse(String(init.body));
      seen.push(body.metric);
      assert.equal(body.to, at.toISOString());
      assert.equal(body.from, new Date(at.getTime() - 30 * 86400000).toISOString());
      assert.equal(body.format, "scalar");
      assert.deepEqual(body.views, { total: { groupBy: [] } });
      return Response.json(meter(body));
    });
    const metrics = await collectPlatformUsage(at);
    assert.deepEqual(seen.sort(), Object.keys(totals).sort());
    assert.ok(metrics.every(m => m.available));
    assert.equal(metrics[3].used, 2681); // The old simple-request counter was 11,493.
    assert.equal(metrics[3].percent, 26.8);
    assert.equal(metrics[4].used, 1362);
    assert.equal(metrics[5].used, totals.blob_storage_size);
    assert.equal(metrics[6].used, totals.blob_data_transfer);
    assert.match(metrics[5].detail, /provider average.*Latest value may differ/);
    assert.match(metrics[3].detail, /rolling last 30 days, including today/);
    assert.doesNotMatch(metrics[3].detail, /complete days|2026-\d{2}-\d{2}/);
  }
});
test("a single failed or missing Vercel meter preserves the other live readings", async t => {
  await platformSetup(t);
  for (const failed of Object.keys(totals)) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) => {
      if (String(input).includes("/teams/")) return Response.json({ billing: { plan: "hobby" } });
      const body = JSON.parse(String(init.body));
      return body.metric === failed ? new Response("", { status: 503 }) : Response.json(meter(body));
    });
    const metrics = await collectPlatformUsage(now);
    assert.equal(metrics.filter(m => m.available).length, 6);
    assert.equal(metrics.find(m => m.id === "blob-simple-ops")?.available, failed !== "blob_simple_operations");
  }
});
test("other or unverified Vercel plans never use Hobby quota percentages", async t => {
  await platformSetup(t);
  for (const team of [{ billing: { plan: "pro" } }, {}]) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) =>
      String(input).includes("/teams/") ? Response.json(team) : Response.json(meter(JSON.parse(String(init.body)))));
    const metrics = await collectPlatformUsage(now);
    assert.ok(metrics.every(m => m.available && m.limit === null && m.limitBasis === "unknown"));
    const report = { ...operationsFixture(), usage: { collectedAt: now.toISOString(), thresholdPercent: 50, metrics, watch: [] } };
    assert.match(renderOperationsHtml(report), /Cap unverified/);
  }
});
test("invalid, scoped, stale or mismatched Vercel meters never produce a quota total; zero remains valid", async t => {
  await platformSetup(t);
  const mutations = [
    (m: ReturnType<typeof meter>) => ({ ...m, results: {} }),
    (m: ReturnType<typeof meter>) => ({ ...m, results: { ...m.results, totalValue: -1 } }),
    (m: ReturnType<typeof meter>) => ({ ...m, metric: { slug: "legacy_counter" } }),
    (m: ReturnType<typeof meter>) => ({ ...m, from: "2026-09-03T00:00:00Z" }),
    (m: ReturnType<typeof meter>) => ({ ...m, to: "2026-10-02T23:59:59Z" }),
    (m: ReturnType<typeof meter>) => ({ ...m, to: "2026-10-04T09:00:00Z" }),
    (m: ReturnType<typeof meter>) => ({ ...m, filterBy: { resourceId: ["one-store"] } }),
    (m: ReturnType<typeof meter>) => ({ ...m, queriedAt: "invalid" }),
    (m: ReturnType<typeof meter>) => ({ ...m, results: { ...m.results, format: "timeseries" } }),
  ];
  for (const mutate of mutations) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) =>
      String(input).includes("/teams/") ? Response.json({ billing: { plan: "hobby" } }) : Response.json(mutate(meter(JSON.parse(String(init.body))))));
    assert.ok((await collectPlatformUsage(now)).every(m => !m.available));
  }
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit) =>
    String(input).includes("/teams/") ? Response.json({ billing: { plan: "hobby" } }) : Response.json({ ...meter(JSON.parse(String(init.body))), results: { format: "scalar", totalValue: 0 } }));
  assert.ok((await collectPlatformUsage(now)).every(m => m.available && m.used === 0));
});

test("compact platform usage omits live dates but retains cache dates and failures", () => {
  const report = operationsFixture();
  const range = "3 Sept 2026, 09:00 UTC–3 Oct 2026, 09:00 UTC";
  report.usage.watch = [];
  report.usage.metrics = [
    { id: "edge-requests", label: "CDN Requests", used: 10, limit: 100, unit: "requests", percent: 10, available: true, source: "live", limitBasis: "provider", detail: `${range} · rolling last 30 days, including today · all projects/stores in team · Hobby included allowance` },
    { id: "function-invocations", label: "Function invocations", used: 20, limit: 100, unit: "invocations", percent: 20, available: true, source: "live", limitBasis: "provider", detail: `${range} · rolling last 30 days, including today · all projects/stores in team · Hobby included allowance` },
    { id: "blob-simple-ops", label: "Blob simple operations", used: 5, limit: null, unit: "ops", percent: 0, available: true, source: "cached", limitBasis: "unknown", detail: "2 Oct 2026, 09:00 UTC · cached observation; Live refresh failed: meter timeout" },
    { id: "blob-advanced-ops", label: "Blob advanced operations", used: 0, limit: 2000, unit: "ops", percent: 0, available: false, detail: "Meter unavailable: permission denied" },
  ];
  const html = renderOperationsHtml(report);
  assert.ok(!html.includes(range));
  for (const text of ["10 / 100", "20 / 100", "10%", "20%", "CACHED", "2 Oct 2026, 09:00 UTC", "meter timeout", "Cap unverified", "Unavailable", "permission denied"]) {
    assert.ok(html.includes(text), `Missing ${text}`);
  }
  assert.doesNotMatch(html, />0%</);
});

test("HTML and plain text format dates in older notes without rewriting URLs", () => {
  const brief = operationsFixture();
  const detail = "2026-09-06–2026-10-05 UTC · provider updated 2026-10-06T10:00:15.011Z · https://example.com/2026-10-06";
  brief.usage = { collectedAt: now.toISOString(), thresholdPercent: 50, watch: [], metrics: [{ id: "resend-daily", label: "Resend daily emails", used: 3, limit: 100, unit: "emails", percent: 3, available: true, limitBasis: "provider", detail }] };
  for (const rendered of [renderOperationsHtml(brief), renderOperationsText(brief)]) {
    assert.match(rendered, /6 Sept 2026–5 Oct 2026 UTC/);
    assert.match(rendered, /6 Oct 2026, 10:00 UTC/);
    assert.match(rendered, /3 emails/);
    assert.match(rendered, /https:\/\/example.com\/2026-10-06/);
    assert.doesNotMatch(rendered, /Cap unverified|No cap|provider updated 2026-/);
  }
});
test("platform cache expires at 24 hours and rejects old sources, other teams and invalid counters", () => {
  const payload = { version: 2, teamId: "offline-team", updatedAt: now.toISOString(), from: "2026-09-03T09:00:00.000Z", to: now.toISOString(), metrics: [{ id: "edge-requests", label: "CDN Requests", used: 20, limit: 100, unit: "requests", available: true, detail: "dated snapshot" }] };
  const parse = (p: unknown, team = "offline-team", at = now) => parsePlatformUsageCache(JSON.stringify(p), team, at);
  assert.equal(parse(payload)?.[0].source, "cached");
  assert.equal(parse(payload)?.[0].percent, 20);
  assert.equal(parse(payload, "another-team"), null);
  assert.equal(parse(payload, "offline-team", new Date(now.getTime() + 86400000)), null);
  assert.equal(parse({ ...payload, updatedAt: "2099-01-01T00:00:00Z" }), null);
  assert.equal(parse({ ...payload, version: undefined }), null);
  assert.equal(parse({ ...payload, version: 1 }), null);
  assert.equal(parse({ ...payload, teamId: undefined }), null);
  assert.equal(parse({ ...payload, metrics: [{ ...payload.metrics[0], used: -1 }] }), null);
});
function gatewayMetricResponse(value = 2, at = now) {
  const to = new Date(Math.floor(at.getTime() / 10_000) * 10_000);
  return {
    summary: [{ totalCost: value }],
    query: {
      scope: { type: "owner", ownerId: "offline-team" },
      reason: "ai_gateway_chart", event: "aiGatewayRequest",
      rollups: { totalCost: { measure: "cost", aggregation: "sum" } },
      groupBy: [] as string[], summaryOnly: true, granularity: { seconds: 10 },
      startTime: new Date(to.getTime() - 30 * 86400000).toISOString(), endTime: to.toISOString(),
    },
  };
}

test("Gateway reports rolling 30-day spend inside the platform card even with purchased credits", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/v1/credits") return Response.json({ balance: "50", total_used: "10" });
    assert.equal(url.origin, "https://vercel.com");
    assert.equal(url.pathname, "/api/observability/metrics");
    assert.equal(url.searchParams.get("ownerId"), "offline-team");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer offline-token");
    assert.ok(init?.signal); assert.equal(init?.method, "POST");
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body, gatewayMetricResponse().query);
    return Response.json(gatewayMetricResponse());
  });
  const m = await collectAiGateway(now);
  assert.equal(m.available, true); assert.equal(m.used, 2); assert.equal(m.percent, 40);
  assert.equal(m.label, "AI Gateway rolling 30-day spend"); assert.equal(m.limitBasis, "budget");
  assert.match(m.detail, /3 Sept 2026, 09:00 UTC–3 Oct 2026, 09:00 UTC/);
  assert.match(m.detail, /rolling last 30 days/); assert.match(m.detail, /\$50.00 credit balance/);
  assert.doesNotMatch(m.detail, /month-to-date|monthly budget|free budget/);
});

test("Gateway uses exactly 30 days across month, leap-year and year boundaries", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  for (const [at, from, to] of [
    ["2026-11-01T00:01:23.456Z", "2026-10-02T00:01:20.000Z", "2026-11-01T00:01:20.000Z"],
    ["2026-03-01T00:00:05.000Z", "2026-01-30T00:00:00.000Z", "2026-03-01T00:00:00.000Z"],
    ["2028-03-01T00:00:05.000Z", "2028-01-31T00:00:00.000Z", "2028-03-01T00:00:00.000Z"],
    ["2027-01-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z", "2027-01-01T00:00:00.000Z"],
  ]) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/credits")) return Response.json({ balance: "4.47", total_used: "1.64" });
      const body = JSON.parse(String(init?.body));
      assert.equal(body.startTime, from); assert.equal(body.endTime, to);
      assert.equal(body.summaryOnly, true); assert.deepEqual(body.groupBy, []);
      assert.equal(Date.parse(to) - Date.parse(from), 30 * 86400000);
      return Response.json({ summary: [{ totalCost: 0.60476 }], query: body });
    });
    const m = await collectAiGateway(new Date(at));
    assert.equal(m.used, 0.60476); assert.equal(m.percent, 12.1); assert.equal(m.available, true);
    assert.match(m.detail, /recent usage is provisional/);
  }
});

test("Gateway rolling budget prefers the new setting and accepts the legacy amount", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  process.env.AI_GATEWAY_30_DAY_BUDGET = "10"; process.env.AI_GATEWAY_MONTHLY_BUDGET = "20";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => String(input).endsWith("/credits")
    ? Response.json({ balance: "50", total_used: "10" }) : Response.json(gatewayMetricResponse(1)));
  const preferred = await collectAiGateway(now);
  assert.equal(preferred.limit, 10); assert.equal(preferred.percent, 10);
  assert.match(preferred.detail, /\$10.00 configured 30-day budget/);
  delete process.env.AI_GATEWAY_30_DAY_BUDGET;
  const legacy = await collectAiGateway(now);
  assert.equal(legacy.limit, 20); assert.equal(legacy.percent, 5);
  assert.doesNotMatch(legacy.detail, /monthly budget/);
});

test("Gateway retains verified lifetime usage if rolling-period metrics fail", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => String(input).endsWith("/credits")
    ? Response.json({ balance: "4.25", total_used: "0.75" }) : new Response("Unavailable", { status: 503 }));
  const m = await collectAiGateway(now);
  assert.equal(m.available, true); assert.equal(m.used, 0.75); assert.equal(m.percent, 0);
  assert.equal(m.label, "AI Gateway lifetime spend"); assert.equal(m.limit, null);
  assert.equal(m.limitBasis, "snapshot"); assert.equal(m.source, "live");
  assert.match(m.detail, /\$4.25 credit balance/); assert.match(m.detail, /Rolling 30-day spend unavailable/);
  assert.match(m.detail, /observed 3 Oct 2026, 09:00 UTC/);
  const report = operationsFixture(); report.usage.metrics = [m]; report.usage.watch = [];
  const html = renderOperationsHtml(report), text = renderOperationsText(report);
  assert.match(html, /AI Gateway lifetime spend/); assert.match(html, /\$0.75/);
  assert.doesNotMatch(html, /Gateway account total|\$4.25 credit balance|observed 3 Oct 2026/);
  assert.match(html, /AI Gateway rolling 30-day budget usage is unavailable/);
  assert.match(text, /AI Gateway lifetime spend: \$0.75 \(Snapshot only\)/);
  assert.doesNotMatch(html, />0%<|All tracked quotas|No cap/);
  assert.doesNotMatch(text.split("\n").find(line => line.startsWith("- AI Gateway"))!, /\(0%\)|No cap| \/ /);
  assert.doesNotMatch(text, /All tracked quotas/);
  report.usage.metrics.push(
    { id: "edge-requests", label: "CDN Requests", used: 10, limit: null, unit: "requests", percent: 0, available: true, limitBasis: "unknown", detail: "Plan unverified" },
    { id: "function-invocations", label: "Function invocations", used: 0, limit: null, unit: "invocations", percent: 0, available: false, detail: "Meter unavailable" },
  );
  assert.match(renderOperationsText(report), /rolling 30-day budget usage is unavailable; some caps are unverified; some other readings are also unavailable/);
});

test("Gateway accepts measured zero but rejects missing, partial, filtered or mismatched rolling totals", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  const missing = gatewayMetricResponse(); missing.summary = [];
  const grouped = gatewayMetricResponse(); grouped.query.groupBy = ["projectId"];
  const wrong = gatewayMetricResponse(); wrong.query.rollups.totalCost.measure = "requests";
  const wrongTeam = gatewayMetricResponse(); wrongTeam.query.scope.ownerId = "another-team";
  const wrongPeriod = gatewayMetricResponse(); wrongPeriod.query.startTime = "2026-10-01T00:00:00.000Z";
  for (const [payload, available] of [
    [gatewayMetricResponse(0), true], [missing, false], [grouped, false], [wrong, false],
    [wrongTeam, false], [wrongPeriod, false], [gatewayMetricResponse(-1), false],
    [{ ...gatewayMetricResponse(), partial: true }, false],
    [{ ...gatewayMetricResponse(), truncated: true }, false],
    [{ ...gatewayMetricResponse(), meta: { errors: ["timeout"] } }, false],
    [{ ...gatewayMetricResponse(), query: { ...gatewayMetricResponse().query, filter: "projectId eq 'other'" } }, false],
  ] as const) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => String(input).endsWith("/credits")
      ? new Response("Unavailable", { status: 503 }) : Response.json(payload));
    const m = await collectAiGateway(now);
    assert.equal(m.available, available); assert.equal(m.percent, 0);
    if (available) { assert.equal(m.used, 0); assert.equal(m.limitBasis, "budget"); assert.match(m.detail, /Credit balance unavailable/); }
  }
});

test("Gateway never converts failed or invalid credit data into a verified zero", async t => {
  await platformSetup(t); process.env.AI_GATEWAY_API_KEY = "offline-key";
  for (const credits of [new Response("Unavailable", { status: 503 }), Response.json({ balance: "", total_used: "" }), Response.json({ balance: "4", total_used: "NaN" }), Response.json({ balance: "4", total_used: "-1" })]) {
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => String(input).endsWith("/credits")
      ? credits.clone() : new Response("Unavailable", { status: 503 }));
    const m = await collectAiGateway(now);
    assert.equal(m.available, false); assert.equal(m.percent, 0); assert.match(m.detail, /Credit balance unavailable/);
  }
});

test("AI Gateway shares the Vercel platform card while retaining its account scope and budget", () => {
  const report = operationsFixture(); report.usage.watch = [];
  const range = "3 Sept 2026, 09:00 UTC–3 Oct 2026, 09:00 UTC";
  const html = renderOperationsHtml(report);
  const platform = html.indexOf('>Vercel platform<');
  const gateway = html.indexOf('AI Gateway rolling 30-day spend', platform);
  const resend = html.indexOf('alt="Resend"', platform);
  assert.ok(platform > 0 && gateway > platform && resend > gateway);
  assert.equal((html.match(/>Vercel platform</g) ?? []).length, 1);
  assert.doesNotMatch(html, />AI Gateway<\/span>|Account spend · Credit balance/);
  assert.match(html, /40% of budget/);
  assert.match(html, /Vercel usage: rolling 30-day window\./);
  assert.doesNotMatch(html, /Live hosting readings:|Hosting: rolling|reporting period shown below/);
  assert.doesNotMatch(html, /Gateway account total|credit balance|configured 30-day budget/);
  assert.match(renderOperationsText(report), /configured 30-day budget/);
  assert.ok(!html.includes(range));
  assert.ok(renderOperationsText(report).includes(range));
});
