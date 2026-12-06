import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { outlineChartText } from "@/lib/chart-font";
import { buildCostLineChartSvg, costChartAttachment } from "@/lib/cost-line-chart";
import { buildGcpBillingChartSvg } from "@/lib/gcp-billing-chart";
import { buildRapidApiChartSvg } from "@/lib/rapidapi-chart";
import { operationsFixture } from "./fixtures";
import { rapidApiFixture } from "./rapidapi-fixture";

test("chart labels become glyph outlines, including currency, dates and unavailable states", async () => {
  const snapshot = rapidApiFixture();
  const svgs = [
    buildGcpBillingChartSvg(operationsFixture().gcpBilling!),
    buildRapidApiChartSvg(snapshot.periods[0], snapshot),
    buildCostLineChartSvg([{ at: 0, cost: -2, startsSegment: true }], 0, 86400000),
    buildCostLineChartSvg([], 0, 86400000, "Cost (USD)", { dailyCalls: [] }),
  ];
  for (const svg of svgs) {
    const outlined = await outlineChartText(svg);
    assert.doesNotMatch(outlined, /<text\b/);
    assert.equal((outlined.match(/<path\b/g) ?? []).length,
      (svg.match(/<path\b/g) ?? []).length + (svg.match(/<text\b/g) ?? []).length);
    assert.match(outlined, /<path d="M[^"]+" fill="#64748b"/);
  }
  await assert.rejects(outlineChartText('<svg><text x="0" y="20" font-size="17">\u{10FFFF}</text></svg>'), /Unsupported chart label/);
});

test("Google and unogsNG PNG labels render identically without any installed system fonts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "email-chart-fonts-"));
  try {
    const config = path.join(directory, "fonts.conf");
    await writeFile(config, '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd"><fontconfig></fontconfig>');
    const snapshot = rapidApiFixture();
    const svgs = [buildGcpBillingChartSvg(operationsFixture().gcpBilling!), buildRapidApiChartSvg(snapshot.periods[0], snapshot)];
    const input = path.join(directory, "charts.json");
    await writeFile(input, JSON.stringify(svgs));
    const expected = await Promise.all(svgs.map(async svg => (await costChartAttachment(svg, "chart")).content));
    // Fontconfig is initialized once per process. A fresh process reproduces a fontless server.
    const result = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { readFile } from "node:fs/promises";
      import { costChartAttachment } from "./src/lib/cost-line-chart.ts";
      const svgs = JSON.parse(await readFile(process.argv[1], "utf8"));
      console.log(JSON.stringify(await Promise.all(svgs.map(async svg => (await costChartAttachment(svg, "chart")).content))));
    `, input], {
      env: { ...process.env, FONTCONFIG_FILE: config, FONTCONFIG_PATH: directory },
      encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024,
    });
    assert.deepEqual(JSON.parse(result), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
