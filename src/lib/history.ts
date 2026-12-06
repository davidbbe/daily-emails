import path from "node:path";
import { materialPersonItems, type DailyBrief } from "@/lib/brief";
import { loadStoredDocument, saveStoredDocument } from "@/lib/document-store";
import type { TrendRegionId } from "@/lib/config";

const BLOB_PATHNAME = "daily-emails/previous-brief.json";
/** Pre-rename path — read fallback until the next successful save. */
const LEGACY_BLOB_PATHNAME = "agent-dave/previous-brief.json";
const LOCAL_PATH = path.join(process.cwd(), ".data", "previous-brief.json");

/** Slim snapshot used for day-over-day comparisons */
export type BriefSnapshot = {
  generatedAt: string;
  tickers: Array<{
    id: string;
    bullets: string[];
    whyItMatters: string;
  }>;
  people: Array<{ id: string; summary: string }>;
  trendTitles: Partial<Record<TrendRegionId, string[]>>;
};

export function toSnapshot(brief: DailyBrief): BriefSnapshot {
  const trendTitles: BriefSnapshot["trendTitles"] = {};
  for (const region of brief.trends.regions) {
    trendTitles[region.id] = region.items
      .map((item) => item.titleEn.trim() || item.title.trim())
      .filter((title) => title.length > 0);
  }

  return {
    generatedAt: brief.generatedAt,
    tickers: brief.tickers.map((t) => ({
      id: t.id,
      bullets: t.bullets.map((b) => b.text),
      whyItMatters: t.whyItMatters,
    })),
    people: brief.people.map((p) => ({
      id: p.id,
      summary: materialPersonItems(p)
        .map((item) => item.summary)
        .join(" | "),
    })),
    trendTitles,
  };
}

function parseSnapshot(text: string): BriefSnapshot | null {
  try {
    return JSON.parse(text) as BriefSnapshot;
  } catch (error) {
    console.warn("history: stored snapshot was not valid JSON", error);
    return null;
  }
}

export async function loadPreviousBrief(): Promise<BriefSnapshot | null> {
  const text = await loadStoredDocument({
    blobPathnames: [BLOB_PATHNAME, LEGACY_BLOB_PATHNAME],
    localPath: LOCAL_PATH,
    probeBlob: true,
  });
  return text ? parseSnapshot(text) : null;
}

/**
 * Persist a snapshot for day-over-day comparisons.
 * Never throws: a failed save must not block the daily email.
 */
export async function savePreviousBrief(snapshot: BriefSnapshot): Promise<void> {
  await saveStoredDocument({
    blobPathname: BLOB_PATHNAME,
    localPath: LOCAL_PATH,
    body: JSON.stringify(snapshot, null, 2),
    local: "fallback",
  });
}
