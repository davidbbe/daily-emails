import assert from "node:assert/strict";
import test from "node:test";
import { headlineAttributesTo, isOwnPost, verifiedQuote } from "@/lib/attribution";

const news = (title: string) => ({ title, link: "https://news.google.com/rss/articles/abc", source: "Reuters" });
const post = (title: string) => ({ title, link: "https://x.com/elonmusk/status/1", source: "X" });

test("headlines count only when the person is the speaker", () => {
  const spoken: Array<[string, string]> = [
    ["Jensen Huang", "Nvidia’s Jensen Huang Tells Employees ‘I Let You Down’"],
    ["Jensen Huang", "Huang tells Nvidia staff, ‘I let you down’ due to ‘my personal failings’"],
    ["Jensen Huang", "Jensen Huang in letter to Nvidia employees: 'I will work tirelessly to earn back your trust'"],
    ["Jensen Huang", "AI models must be practically free, says Nvidia CEO Jensen Huang"],
    ["Jensen Huang", "AI agents will replace IT departments: Jensen Huang"],
    ["Alex Karp", "Palantir stock gains as CEO Karp signals AI growth without hiring"],
    ["Sam Altman", "Sam Altman calls on cryptographers to help build a safer internet with AI"],
    ["Sam Altman", "Demand will triple next year, according to OpenAI chief Sam Altman"],
    ["Sam Altman", "After the vote, Altman has said costs will fall"],
    ["Donald Trump", "Trump says Democrats gave Iran a 'Hope Certificate' after Senate defense bill vote"],
  ];
  const mentioned: Array<[string, string]> = [
    ["Jensen Huang", "Chuck Schumer urges Nvidia CEO Jensen Huang to resign As House Moves to vote"],
    ["Jensen Huang", "Chuck Schumer vows further action against Nvidia and Jensen Huang after AI bill passes"],
    ["Jensen Huang", "Schumer to Jensen Huang: 'Step down now'"],
    ["Jensen Huang", "Lawsuit against Nvidia CEO Jensen Huang says he misled investors"],
    ["Jensen Huang", "Why Did Nvidia Bring Back Jensen Huang? Its Board Just Told Congress"],
    ["Sam Altman", "OpenAI shuts down test model after it creates ‘daughter’, holds group wedding"],
    ["Sam Altman", "Andrew Garfield says playing Sam Altman reaffirmed his love for ‘the things that matter’"],
    ["Sam Altman", "Altman told to testify before Senate panel"],
    ["Elon Musk", "German solar stocks rally after Elon Musk post"],
    ["Elon Musk", "Trump Accounts: Elon Musk's SpaceX gives millions of shares to kids"],
    ["Donald Trump", "Trump administration says tariffs will rise"],
    ["Alex Karp", "Andrej Karpathy says agents need better memory"],
  ];
  for (const [name, title] of spoken) assert.equal(headlineAttributesTo(name, title), true, title);
  for (const [name, title] of mentioned) assert.equal(headlineAttributesTo(name, title), false, title);
});

test("a story published on X is not the person's own post", () => {
  assert.equal(isOwnPost(post("Hello")), true);
  assert.equal(isOwnPost({ ...news("Hello"), source: "X" }), false);
});

test("quotes must appear in the post, or inside quotation marks in the headline", () => {
  const headline = news("Huang tells Nvidia staff, ‘I let you down’ due to ‘my personal failings’");
  assert.equal(verifiedQuote("I let you down", headline), "I let you down");
  assert.equal(verifiedQuote("Huang tells Nvidia staff, I let you down", headline), undefined);
  assert.equal(verifiedQuote("I will resign tomorrow", headline), undefined);
  assert.equal(verifiedQuote("We won't stop here", news("Altman: 'We won't stop here'")), "We won't stop here");

  const own = post("Tariffs on chips start next month. We’ll build here! — quoting @someone: Prices will double");
  assert.equal(verifiedQuote("Tariffs on chips start next month", own), "Tariffs on chips start next month");
  assert.equal(verifiedQuote("Tariffs on chips… We'll build here", own), "Tariffs on chips… We'll build here");
  assert.equal(verifiedQuote("Prices will double", own), undefined);
  assert.equal(verifiedQuote("Tariffs on cars", own), undefined);
  assert.equal(verifiedQuote("  ", own), undefined);
});
