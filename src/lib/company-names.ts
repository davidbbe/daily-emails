/**
 * "Strategy" is the company that used to be called MicroStrategy, but the name reads like an
 * ordinary word. Models turned "Strategy buys 1,500 BTC as Strive adds 40 more" into a purchase
 * by Strive. Spell the company out in the text a model reads; displayed headlines keep their wording.
 */
const FULL_NAME = "Strategy (the company formerly named MicroStrategy)";

/** What follows the name when it is the company: a verb, a possessive, or a share reference. */
const FOLLOWS_COMPANY =
  /^(?:[’']s\s|\s+(?:buys?|bought|adds?|added|acquires?|acquired|purchases?|purchased|sells?|sold|holds?|now|raises?|raised|stacks?|scoops?|resumes?|pauses?|skips?|expands?|boosts?|lifts?|issues?|launches|announces?|reports?|posts|files|plans to|says|will|has|is|inc|stock|shares|ceo)\b|\s+\(?(?:NASDAQ:\s*)?MSTR\b)/i;

/** Words that can sit directly before a company name. Any other capitalized word makes it "Pricing Strategy". */
const LEADS_INTO_NAME = /^(?:as|after|while|and|but|why|how|when|if|with|from|by|is|will|does|did|can|should)$/i;

export function clarifyCompanies(headline: string): string {
  if (/MicroStrategy/i.test(headline)) return headline;
  return headline.replace(/\bStrategy\b/g, (word, offset: number) => {
    if (!FOLLOWS_COMPANY.test(headline.slice(offset + word.length))) return word;
    const before = /([\w’'-]+)\s+$/.exec(headline.slice(0, offset))?.[1];
    return !before || LEADS_INTO_NAME.test(before) ? FULL_NAME : word;
  });
}
