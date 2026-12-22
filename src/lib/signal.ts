import type { BulletFlag } from "@/lib/brief";

/** Stock-picking, predictions and teasers: they never report something that happened. */
const OPINION =
  /\b(?:here's (?:why|what|my|how|where|when|the)|should you|time to (?:buy|sell|take)|predictions?|could be \d|undervalued|overvalued|conviction|no-brainer|bombshell|better buy|buy (?:now|before|the dip)|too late|if you(?:'d| had) invested|history says|what must be true)\b|\$[\d,]+ in [\w ]+ stock\b/i;

/** Third-party views, chart patterns and unconfirmed reports: worth watching, but not settled company news. */
const COMMENTARY =
  /\banalysts? (?!(?:estimate|expectation|forecast|consensus|view)s?\b)(?:\w+ ){0,2}?(?:warn|say|predict|see|expect|turn|slash|raise|cut|lift|boost)|\b(?:price|stock|share) targets?\b|\b(?:buy|sell|hold|neutral|overweight|underweight|outperform) rating\b|\b(?:best idea|top pick)s?\b|\binitiates? (?:coverage|with|at)\b|\b(?:up|down)grade[ds]?\b|\b(?:death|golden) cross\b|\breportedly\b|\brumou?r|\bin talks\b/i;

const MOVE_VERBS =
  "jump(?:s|ed)|surg(?:es|ed)|soar(?:s|ed)|rall(?:ies|ied)|gain(?:s|ed)|climb(?:s|ed)|rises|rose|up(?! to)|fell|falls|drop(?:s|ped)|plung(?:es|ed)|sank|sinks|slides|slid|tumbl(?:es|ed)|down(?! to)|lost|loses|crash(?:es|ed)";

/** A move of at least this size in the ticker itself is worth watching. */
const BIG_MOVE_PCT = 5;

/** True when the headline reports a large move that already happened in this ticker. */
export function reportsBigMove(headline: string, names: string[]): boolean {
  return names.some((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Same clause only: "Tesla Stock Jumped 13%", not "IREN fell 60%, but Microsoft…".
    const match = new RegExp(
      `\\b${escaped}\\b(?:'s)?(?:\\s+[^\\s,.;:?!]+){0,4}?\\s+(?:${MOVE_VERBS})\\s+(?:[^\\s,.;:?!]+\\s+){0,2}?(\\d+(?:\\.\\d+)?)%`,
      "i",
    ).exec(headline);
    return match ? Number(match[1]) >= BIG_MOVE_PCT : false;
  });
}

/**
 * Correct a model label that its own source headline contradicts. The model still makes the
 * judgment call; these rules only catch the cases a headline settles by itself.
 */
export function checkedFlag(flag: BulletFlag, headline: string | undefined, names: string[]): BulletFlag {
  // Without a source there is nothing to act on.
  if (!headline) return flag === "Actionable" ? "Watch" : flag;
  const title = headline.replace(/[’‘]/g, "'");
  if (flag === "Noise") return reportsBigMove(title, names) ? "Watch" : flag;
  if (flag !== "Actionable") return flag;
  if (OPINION.test(title)) return reportsBigMove(title, names) ? "Watch" : "Noise";
  return COMMENTARY.test(title) ? "Watch" : flag;
}
