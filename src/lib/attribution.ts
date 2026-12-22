/** Checks that a person actually said something, instead of trusting the model to notice. */

type Sourced = { title: string; link: string; source?: string };

const GOOGLE_NEWS = "https://news.google.com/";

/** A post from the person's own account, not a news story that happens to be published on X. */
export function isOwnPost(item: Sourced): boolean {
  return (
    (item.source === "X" || item.source === "Truth Social") &&
    !item.link.startsWith(GOOGLE_NEWS)
  );
}

const SPEECH =
  "says?|tells|warns?|announces|vows|pledges|promises|predicts|expects|argues|claims|calls|urges|reveals|confirms|denies|defends|slams|praises|admits|insists|believes|thinks|threatens|proposes|explains|posts|tweets|writes|teases|hints|dismisses|rejects|outlines|shares|apologi[sz]es|responds|signals|declares|suggests|acknowledges|touts|stresses|addresses|criticizes|celebrates|unveils|launches|signs|orders|imposes|wants|sees|weighs in|takes aim|pushes back|doubles down";
/** Past tense also reads as passive ("Altman told to testify"), so a following to/by is excluded. */
const SPEECH_PAST =
  "(?:said|told|warned|announced|vowed|pledged|promised|predicted|argued|claimed|revealed|confirmed|denied|admitted|apologi[sz]ed|unveiled|posted|tweeted|wrote)(?!\\s+(?:to|by)\\b)";
const FILLER = "(?:(?:just|also|again|now|publicly|personally|finally|still|has|had)\\s+){0,2}";
/** Up to three words such as "Nvidia CEO" between a cue and the name. */
const TITLE_WORDS = "(?:[\\w.&'’-]+\\s+){0,3}";
/** "Lawsuit against Nvidia CEO Jensen Huang says…": the name is an object, not the speaker. */
const OBJECT_BEFORE =
  /\b(?:against|of|to|for|with|about|on|by|from|after|over|than|playing)\s+(?:(?:[A-Z][\w.&'’-]*|chief|boss|founder|president)\s+){0,3}$/;

function namePattern(name: string) {
  const parts = name.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const surname = parts.at(-1)!;
  return `(?:${parts.join("\\s+")}|${surname})`;
}

/** True when the headline presents `name` as the speaker, not merely the subject of coverage. */
export function headlineAttributesTo(name: string, headline: string): boolean {
  const person = namePattern(name);

  // "Jensen Huang says…", "Huang, Nvidia's CEO, warns…"
  const asSubject = new RegExp(
    `\\b${person}(?:,[^,]{1,40},)?\\s+${FILLER}(?:(?:${SPEECH})\\b|${SPEECH_PAST})`,
    "gi",
  );
  // "Sam Altman: …", "Jensen Huang in letter to staff: 'I will…'"
  const beforeColon = new RegExp(`\\b${person}(?:\\s*:|\\s+(?:in|on|at)\\b[^:]{0,60}:\\s*['‘“"])`, "gi");
  for (const pattern of [asSubject, beforeColon]) {
    for (const match of headline.matchAll(pattern)) {
      if (!OBJECT_BEFORE.test(headline.slice(0, match.index))) return true;
    }
  }

  // "…, says Nvidia CEO Jensen Huang", "… according to Sam Altman", "…: Jensen Huang"
  const clauseEnd = "\\s*(?:$|[,.;|–—-])";
  return [
    `[,'’"”–—-]\\s*(?:says|said|warns)\\s+${TITLE_WORDS}${person}${clauseEnd}`,
    `\\baccording to\\s+${TITLE_WORDS}${person}${clauseEnd}`,
    `:\\s+${TITLE_WORDS}${person}\\s*$`,
  ].some((pattern) => new RegExp(pattern, "i").test(headline));
}

function comparable(text: string) {
  return text
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();
}

function containsQuote(text: string, quote: string) {
  const haystack = ` ${comparable(text)} `;
  const parts = quote.split(/…|\.{3}/).map(comparable).filter(Boolean);
  let from = 0;
  for (const part of parts) {
    const at = haystack.indexOf(` ${part} `, from);
    if (at < 0) return false;
    from = at + part.length + 1;
  }
  return parts.length > 0;
}

/**
 * Keep a quote only when the source shows those words. A headline must put them in
 * quotation marks; otherwise they are the reporter's words, not the person's.
 */
export function verifiedQuote(quote: string | undefined, item: Sourced): string | undefined {
  const text = quote?.trim();
  if (!text) return undefined;
  if (isOwnPost(item)) {
    // X posts carry the text of a quoted post after this marker; that part is someone else's.
    const own = item.title.split(" — quoting ")[0];
    return containsQuote(own, text) ? text : undefined;
  }
  if (comparable(text).split(" ").length < 3) return undefined;
  const quoted = item.title.matchAll(/(?:^|[\s(:—–-])['‘“"](.+?)['’”"](?=$|[\s,.:;!?)])/g);
  return [...quoted].some(([, words]) => containsQuote(words, text)) ? text : undefined;
}
