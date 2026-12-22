import assert from "node:assert/strict";
import test from "node:test";
import { PEOPLE } from "@/lib/config";
import { renderBriefHtml, renderBriefText } from "@/lib/email";
import { unavailableRedditFeeds } from "@/lib/reddit";
import { briefFixture } from "./fixtures";

const render = (brief: ReturnType<typeof briefFixture>) => [renderBriefHtml(brief), renderBriefText(brief)];

test("a failed source is named in both email formats, and a quiet day stays silent", () => {
  const down = briefFixture();
  down.reddit = unavailableRedditFeeds();
  down.peopleUnavailable = PEOPLE.map((person) => person.id);
  down.trends.regions = [{ id: "us", label: "United States", items: [] }, { id: "thailand", label: "Thailand", items: [] }];
  for (const content of render(down)) {
    assert.match(content, /Reddit posts are unavailable today/);
    assert.match(content, /Speeches and announcements could not be checked today/);
    assert.match(content, /Google Trends could not be reached today/);
  }

  const quiet = briefFixture();
  quiet.reddit = unavailableRedditFeeds().map((feed) => ({ ...feed, unavailable: undefined }));
  quiet.peopleUnavailable = [];
  for (const content of render(quiet)) assert.doesNotMatch(content, /unavailable|could not be/i);
});

test("a partial outage names only what is missing", () => {
  const brief = briefFixture();
  const [first, ...rest] = unavailableRedditFeeds();
  brief.reddit = [first, ...rest.map((feed) => ({ ...feed, unavailable: undefined, posts: [{ title: "A post", permalink: "https://www.reddit.com/r/x/comments/1/" }] }))];
  brief.peopleUnavailable = ["altman"];
  brief.trends.regions = [
    { id: "us", label: "United States", items: [{ rank: 1, title: "gold", titleEn: "gold", approxTraffic: "20K+" }] },
    { id: "thailand", label: "Thailand", items: [] },
  ];
  for (const content of render(brief)) {
    assert.match(content, /Unavailable today: r\/pics\./);
    assert.match(content, /Could not be checked today: Sam Altman\./);
    assert.match(content, /Trends unavailable today/);
  }
});

test("an untranslated headline is linked without showing the original script", () => {
  const brief = briefFixture();
  brief.trends.regions = [{ id: "thailand", label: "Thailand", items: [
    { rank: 1, title: "ราคาทอง", titleEn: "Gold price", approxTraffic: "2K+", newsTitle: "ราคาทองวันนี้", newsUrl: "https://example.com/gold", newsSource: "Example" },
  ] }];
  for (const content of render(brief)) {
    assert.match(content, /Related story/);
    assert.doesNotMatch(content, /[\u0E00-\u0E7F]/);
  }
});
