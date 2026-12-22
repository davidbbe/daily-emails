import { REDDIT_SUBREDDITS } from "@/lib/config";

export type RedditPost = {
  title: string;
  permalink: string;
  author?: string;
  thumbnail?: string;
};

export type RedditWindow = "day" | "week" | "hot";

export type RedditSubFeed = {
  id: string;
  label: string;
  window: RedditWindow;
  posts: RedditPost[];
  /** The source failed or was not reached in time; distinct from a quiet day. */
  unavailable?: boolean;
};

type ArchiveImage = {
  url?: string;
  u?: string;
  width?: number;
  x?: number;
};

type ArchiveMedia = {
  status?: string;
  s?: ArchiveImage;
  p?: ArchiveImage[];
};

type ArchivePost = {
  id?: string;
  title?: string;
  author?: string;
  score?: number;
  url?: string;
  thumbnail?: string;
  created_utc?: number;
  over_18?: boolean;
  preview?: { images?: Array<{ source?: ArchiveImage; resolutions?: ArchiveImage[] }> };
  media_metadata?: Record<string, ArchiveMedia>;
  gallery_data?: { items?: Array<{ media_id?: string }> };
  media?: { oembed?: { thumbnail_url?: string } };
};

const USER_AGENT =
  "Mozilla/5.0 (compatible; daily-emails-brief/1.0; +https://github.com/)";

const ARCHIVE_URL = "https://arctic-shift.photon-reddit.com/api/posts/search";
const ARCHIVE_IDS_URL = "https://arctic-shift.photon-reddit.com/api/posts/ids";
const DAY_SECONDS = 24 * 60 * 60;
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const PREVIEW_MIN_WIDTH = 320;

const IMAGE_HOSTS = new Set([
  "i.redd.it",
  "preview.redd.it",
  "external-preview.redd.it",
  "i.imgur.com",
]);

class RedditRateLimitError extends Error {
  constructor(status: number) {
    super(`status code ${status}`);
    this.name = "RedditRateLimitError";
  }
}

function imageUrl(value: string | undefined) {
  if (!value) return undefined;
  const decoded = value.replaceAll("&amp;", "&").trim();
  try {
    const host = new URL(decoded).hostname.toLowerCase();
    if (IMAGE_HOSTS.has(host)) return decoded;
  } catch {
    return undefined;
  }
  return undefined;
}

/** Prefer a preview around the email's thumbnail size, then any larger original. */
function bestSizedImage(candidates: ArchiveImage[]) {
  const usable = candidates.flatMap((item) => {
    const url = imageUrl(item.url || item.u);
    if (!url) return [];
    return [{ url, width: item.width || item.x || 0 }];
  });
  const fitted = usable
    .filter((item) => item.width >= PREVIEW_MIN_WIDTH)
    .sort((a, b) => a.width - b.width);
  if (fitted.length > 0) return fitted[0]?.url;
  usable.sort((a, b) => b.width - a.width);
  return usable[0]?.url;
}

function metadataImage(meta: ArchiveMedia | undefined) {
  if (!meta || (meta.status && meta.status !== "valid")) return undefined;
  return bestSizedImage([...(meta.p ?? []), ...(meta.s ? [meta.s] : [])]);
}

function galleryImage(post: ArchivePost) {
  const meta = post.media_metadata;
  if (!meta) return undefined;
  const ordered = (post.gallery_data?.items ?? []).flatMap((item) => {
    const entry = item.media_id ? meta[item.media_id] : undefined;
    return entry ? [entry] : [];
  });
  const entries = ordered.length > 0 ? ordered : Object.values(meta);
  for (const entry of entries) {
    const image = metadataImage(entry);
    if (image) return image;
  }
  return undefined;
}

/**
 * A sized preview (~320px+) comes first: direct i.redd.it links are full-resolution
 * originals, often several MB, and Gmail's image proxy does not resize them.
 */
function imageFromPost(post: ArchivePost) {
  const preview = post.preview?.images?.[0];
  const framed = preview
    ? bestSizedImage([...(preview.resolutions ?? []), ...(preview.source ? [preview.source] : [])])
    : undefined;
  if (framed) return framed;

  const gallery = galleryImage(post);
  if (gallery) return gallery;

  const direct = imageUrl(post.url);
  if (direct) return direct;

  return imageUrl(post.thumbnail) ?? imageUrl(post.media?.oembed?.thumbnail_url);
}

function postId(permalink: string) {
  return permalink.match(/\/comments\/([^/]+)/)?.[1];
}

/** Highest-scoring posts from the last 24 hours in one archive page set. */
export function redditPostsFromArchive(
  subreddit: string,
  posts: ArchivePost[],
  limit: number,
  nowMs = Date.now(),
): RedditPost[] {
  const cutoff = nowMs / 1000 - DAY_SECONDS;
  const seen = new Set<string>();
  const ranked = posts
    .filter((post) => {
      const id = post.id?.trim();
      const title = post.title?.trim();
      if (!id || !title || post.over_18 || seen.has(id)) return false;
      if ((post.created_utc ?? 0) < cutoff) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  return ranked.slice(0, limit).map((post) => ({
    title: post.title?.trim() ?? "",
    permalink: `https://www.reddit.com/r/${subreddit}/comments/${post.id}/`,
    author: post.author?.trim() || undefined,
    thumbnail: imageFromPost(post),
  }));
}

async function fetchArchivePage(
  subreddit: string,
  before: number | undefined,
  signal: AbortSignal,
): Promise<ArchivePost[]> {
  const url = new URL(ARCHIVE_URL);
  url.searchParams.set("subreddit", subreddit);
  url.searchParams.set("after", "24h");
  url.searchParams.set("limit", String(PAGE_SIZE));
  url.searchParams.set("sort", "desc");
  url.searchParams.set(
    "fields",
    "id,title,author,score,url,created_utc,over_18",
  );
  if (before) url.searchParams.set("before", String(before));

  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    cache: "no-store",
  });

  if (response.status === 429 || response.status === 503) {
    throw new RedditRateLimitError(response.status);
  }
  if (!response.ok) {
    throw new Error(`status code ${response.status}`);
  }

  const body = (await response.json()) as { data?: ArchivePost[]; error?: string };
  if (!Array.isArray(body.data)) throw new Error(body.error || "no post list in the response");
  return body.data;
}

/** Galleries and videos omit an image URL on the search row. The id lookup has the preview. */
async function fillMissingThumbnails(
  posts: RedditPost[],
  signal: AbortSignal,
): Promise<RedditPost[]> {
  const missingIds = posts.flatMap((post) => {
    if (post.thumbnail) return [];
    const id = postId(post.permalink);
    return id ? [id] : [];
  });
  if (missingIds.length === 0 || signal.aborted) return posts;

  const url = new URL(ARCHIVE_IDS_URL);
  url.searchParams.set("ids", missingIds.join(","));
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`status code ${response.status}`);
    const body = (await response.json()) as { data?: ArchivePost[] };
    const images = new Map<string, string>();
    for (const post of Array.isArray(body.data) ? body.data : []) {
      const id = post.id?.trim();
      const image = imageFromPost(post);
      if (id && image) images.set(id, image);
    }
    return posts.map((post) => {
      if (post.thumbnail) return post;
      const image = images.get(postId(post.permalink) ?? "");
      return image ? { ...post, thumbnail: image } : post;
    });
  } catch (error) {
    console.warn("reddit: thumbnail lookup failed", error);
    return posts;
  }
}

async function fetchSubredditTop(
  subreddit: string,
  limit: number,
  signal: AbortSignal,
): Promise<RedditPost[]> {
  const collected: ArchivePost[] = [];
  let before: number | undefined;

  for (let page = 0; page < MAX_PAGES; page++) {
    if (signal.aborted) break;
    let posts: ArchivePost[];
    try {
      posts = await fetchArchivePage(subreddit, before, signal);
    } catch (error) {
      if (collected.length === 0) throw error;
      console.warn(`reddit: r/${subreddit} page ${page + 1} failed`, error);
      break;
    }
    collected.push(...posts);
    if (posts.length < PAGE_SIZE) break;

    const oldest = posts.reduce((min, post) => {
      const created = post.created_utc ?? Number.POSITIVE_INFINITY;
      return Math.min(min, created);
    }, Number.POSITIVE_INFINITY);
    if (!Number.isFinite(oldest) || (before !== undefined && oldest >= before)) break;
    const cutoff = Date.now() / 1000 - DAY_SECONDS;
    if (oldest <= cutoff) break;
    before = oldest;
  }

  const ranked = redditPostsFromArchive(subreddit, collected, limit);
  return fillMissingThumbnails(ranked, signal);
}

/**
 * Top posts for the configured subreddits.
 * Reddit's public RSS feeds started returning 404 on 18 Nov 2026, so this
 * reads the Arctic Shift archive of the last 24 hours and keeps the
 * highest-scoring posts. A rate limit skips that subreddit and continues
 * with the rest, instead of waiting out the provider window.
 */
export async function collectRedditTops(
  timeoutMs = 60_000,
): Promise<RedditSubFeed[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const results = new Map<string, RedditPost[]>();

  for (const sub of REDDIT_SUBREDDITS) {
    if (signal.aborted) break;
    try {
      results.set(sub.id, await fetchSubredditTop(sub.id, sub.limit, signal));
    } catch (error) {
      console.warn(`reddit: r/${sub.id} failed`, error);
    }
  }

  // One subreddit can have a quiet day; all of them empty means the archive stopped collecting.
  if (![...results.values()].some((posts) => posts.length > 0)) {
    console.warn("reddit: no subreddit returned a post from the last 24 hours");
    return unavailableRedditFeeds();
  }

  return unavailableRedditFeeds().map((feed) => {
    const posts = results.get(feed.id);
    return posts ? { id: feed.id, label: feed.label, window: feed.window, posts } : feed;
  });
}

export function unavailableRedditFeeds(): RedditSubFeed[] {
  return REDDIT_SUBREDDITS.map((sub) => ({
    id: sub.id,
    label: `r/${sub.id}`,
    window: "day",
    posts: [],
    unavailable: true,
  }));
}
