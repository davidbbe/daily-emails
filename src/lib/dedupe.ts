/** Words that say nothing about which story a headline covers. */
const FILLER = new Set(
  "a an and are as at be but by can could did do does for from has have he her here his how in into is it its just may more most new not now of off on or our out over says say she should so than that the their this to today up was we what when where which who why will with would you your after amid before stock stocks share shares investor investors market markets inc corp group company".split(" "),
);

/** Reduce simple endings so "backs", "backed" and "backing" compare equal. */
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(?:ing|ies|ed|es|s)$/, "") : word;
}

function storyWords(text: string, ignore: Set<string>): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/'s\b/g, "")
    .match(/[\p{L}\p{N}]+(?:[.,]\d+)*/gu) ?? [];
  return new Set(words.filter((word) => !FILLER.has(word) && !ignore.has(word)).map(stem));
}

const MIN_SHARED = 3;
/** Strict on purpose: dropping a different story is worse than keeping a rewording, which the model merges. */
const MIN_OVERLAP = 0.7;

/**
 * True when two headlines tell the same story: most of the shorter one's meaningful words
 * appear in the other. `names` (the ticker itself) are ignored, since every headline has them.
 */
export function isSameStory(a: string, b: string, names: string[] = []): boolean {
  const ignore = new Set(names.flatMap((name) => name.toLowerCase().split(/\s+/)));
  const left = storyWords(a, ignore);
  const right = storyWords(b, ignore);
  const smaller = Math.min(left.size, right.size);
  if (smaller === 0) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const shared = [...left].filter((word) => right.has(word)).length;
  if (shared === left.size && shared === right.size) return true;
  return shared >= MIN_SHARED && shared / smaller >= MIN_OVERLAP;
}

/** Keep the first item of each story, in order. */
export function uniqueStories<T extends { title: string }>(items: T[], names: string[] = []): T[] {
  const kept: T[] = [];
  for (const item of items) {
    if (!kept.some((other) => isSameStory(other.title, item.title, names))) kept.push(item);
  }
  return kept;
}
