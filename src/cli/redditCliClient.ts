import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  FeedCommentItem,
  FeedPostItem,
  FeedResponse,
  FeedSort,
  FeedTimeframe,
  SubredditSummary,
} from '../shared/api';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEVVIT_BIN = path.join(PROJECT_ROOT, 'node_modules', 'devvit', 'bin', 'devvit.js');
const CACHE_TTL_MS = 60_000;

const VALID_SORTS: readonly FeedSort[] = [
  'hot',
  'new',
  'top',
  'rising',
  'controversial',
  'best',
];

const VALID_TIMEFRAMES: readonly FeedTimeframe[] = [
  'hour',
  'day',
  'week',
  'month',
  'year',
  'all',
];

type CacheEntry = {
  expiresAt: number;
  data: FeedResponse;
};

const feedCache = new Map<string, CacheEntry>();

export const normalizeSubredditName = (raw: string): string | null => {
  const cleaned = raw.trim().replace(/^\/?r\//i, '').replace(/\/+$/, '');
  if (!/^[a-zA-Z0-9_]{2,21}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
};

export const parseFeedSort = (raw: string | undefined): FeedSort => {
  if (!raw) return 'hot';
  const lower = raw.toLowerCase();
  return VALID_SORTS.find((item) => item === lower) ?? 'hot';
};

export const parseFeedTimeframe = (raw: string | undefined): FeedTimeframe => {
  if (!raw) return 'day';
  const lower = raw.toLowerCase();
  return VALID_TIMEFRAMES.find((item) => item === lower) ?? 'day';
};

export const clampLimit = (
  raw: string | number | undefined,
  fallback = 10
): number => {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(50, Math.round(parsed)));
};

export const isPostTid = (value: string): value is `t3_${string}` =>
  /^t3_[a-z0-9]+$/i.test(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getString = (obj: Record<string, unknown>, key: string): string | undefined => {
  const val = obj[key];
  return typeof val === 'string' ? val : undefined;
};

const getNumber = (obj: Record<string, unknown>, key: string): number | undefined => {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
};

const getBoolean = (obj: Record<string, unknown>, key: string): boolean | undefined => {
  const val = obj[key];
  return typeof val === 'boolean' ? val : undefined;
};

const runDevvitCli = async (args: string[]): Promise<string> => {
  const { stdout } = await execFileAsync(
    'node',
    ['--no-warnings=ExperimentalWarning', DEVVIT_BIN, ...args],
    {
      cwd: PROJECT_ROOT,
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  return stdout;
};

const devvitCurlJson = async (url: string): Promise<unknown> => {
  const stdout = await runDevvitCli(['curl', url]);
  return JSON.parse(stdout);
};

export const getCliUsername = async (): Promise<string> => {
  try {
    const out = await runDevvitCli(['whoami']);
    const match = /Logged in as\s+(?:u\/)?([A-Za-z0-9_-]+)/i.exec(out);
    if (match && match[1]) {
      return match[1];
    }
    const trimmed = out.trim();
    return trimmed.length > 0 ? trimmed : 'anonymous';
  } catch {
    return 'anonymous';
  }
};

const extractDomain = (url: string, subredditName: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return `self.${subredditName}`;
  }
};

const decodeHtmlUrl = (raw: string | undefined): string | undefined =>
  raw ? raw.replace(/&amp;/g, '&') : undefined;

const serializeRedditPost = (data: Record<string, unknown>): FeedPostItem => {
  const id = getString(data, 'name') ?? `t3_${getString(data, 'id') ?? ''}`;
  const subredditName = getString(data, 'subreddit') ?? 'reddit';
  const permalink = getString(data, 'permalink') ?? '';
  const url = getString(data, 'url') ?? `https://www.reddit.com${permalink}`;
  const isSelf = getBoolean(data, 'is_self') ?? false;
  const rawThumb = getString(data, 'thumbnail');
  const thumbnailUrl =
    rawThumb && rawThumb.startsWith('http') ? decodeHtmlUrl(rawThumb) : undefined;

  let previewImageUrl = thumbnailUrl;
  const preview = data['preview'];
  if (isRecord(preview) && Array.isArray(preview['images'])) {
    const firstImg = preview['images'][0];
    if (isRecord(firstImg) && isRecord(firstImg['source'])) {
      previewImageUrl =
        decodeHtmlUrl(getString(firstImg['source'], 'url')) ?? previewImageUrl;
    }
  }

  const createdUtc = getNumber(data, 'created_utc') ?? Date.now() / 1000;
  const body = getString(data, 'selftext');

  return {
    id,
    title: getString(data, 'title') ?? '(untitled)',
    authorName: getString(data, 'author') ?? '[deleted]',
    subredditName,
    permalink,
    url,
    domain: isSelf
      ? `self.${subredditName}`
      : getString(data, 'domain') ?? extractDomain(url, subredditName),
    score: getNumber(data, 'score') ?? 0,
    numberOfComments: getNumber(data, 'num_comments') ?? 0,
    createdAt: new Date(createdUtc * 1000).toISOString(),
    body: body && body.length > 0 ? body : undefined,
    thumbnailUrl,
    previewImageUrl,
    flairText: getString(data, 'link_flair_text'),
    flairBgColor: getString(data, 'link_flair_background_color'),
    flairTextColor: getString(data, 'link_flair_text_color'),
    stickied: getBoolean(data, 'stickied') ?? false,
    nsfw: getBoolean(data, 'over_18') ?? false,
    spoiler: getBoolean(data, 'spoiler') ?? false,
    locked: getBoolean(data, 'locked') ?? false,
    isSelf,
  };
};

const fetchSubredditAbout = async (
  subreddit: string,
  sort: FeedSort
): Promise<SubredditSummary | undefined> => {
  const lower = subreddit.toLowerCase();
  if (sort === 'best' || lower === 'all' || lower === 'popular') {
    return undefined;
  }

  try {
    const json = await devvitCurlJson(
      `https://oauth.reddit.com/r/${encodeURIComponent(subreddit)}/about.json`
    );
    if (!isRecord(json) || !isRecord(json['data'])) return undefined;
    const data = json['data'];
    const name = getString(data, 'display_name') ?? subreddit;
    return {
      name,
      title: getString(data, 'title'),
      description: getString(data, 'public_description'),
      subscribersCount: getNumber(data, 'subscribers'),
      activeCount: getNumber(data, 'active_user_count'),
      nsfw: getBoolean(data, 'over18'),
    };
  } catch {
    return undefined;
  }
};

export type CliFeedQuery = {
  subreddit: string;
  sort: FeedSort;
  timeframe: FeedTimeframe;
  query: string;
  after?: string | undefined;
  limit: number;
  refresh?: boolean | undefined;
};

const buildListingUrl = (params: CliFeedQuery): string => {
  const qs = new URLSearchParams({
    limit: String(params.limit),
    raw_json: '1',
  });
  if (params.after) {
    qs.set('after', params.after);
  }

  if (params.query.length > 0) {
    qs.set('q', params.query);
    qs.set('restrict_sr', params.subreddit.toLowerCase() === 'all' ? '0' : '1');
    qs.set(
      'sort',
      params.sort === 'new' || params.sort === 'top' || params.sort === 'hot'
        ? params.sort
        : 'relevance'
    );
    qs.set('t', params.timeframe);
    return `https://oauth.reddit.com/r/${encodeURIComponent(params.subreddit)}/search.json?${qs.toString()}`;
  }

  if (params.sort === 'best') {
    return `https://oauth.reddit.com/best.json?${qs.toString()}`;
  }

  if (params.sort === 'top' || params.sort === 'controversial') {
    qs.set('t', params.timeframe);
  }

  return `https://oauth.reddit.com/r/${encodeURIComponent(params.subreddit)}/${params.sort}.json?${qs.toString()}`;
};

export const pullCliFeed = async (params: CliFeedQuery): Promise<FeedResponse> => {
  const cacheKey = [
    params.subreddit.toLowerCase(),
    params.sort,
    params.timeframe,
    params.query.toLowerCase(),
    params.after ?? 'first',
    String(params.limit),
  ].join(':');

  if (!params.refresh) {
    const hit = feedCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        ...hit.data,
        cached: true,
      };
    }
  }

  const url = buildListingUrl(params);
  const [listingJson, subredditInfo] = await Promise.all([
    devvitCurlJson(url),
    params.after
      ? Promise.resolve(undefined)
      : fetchSubredditAbout(params.subreddit, params.sort),
  ]);

  const listingData =
    isRecord(listingJson) && isRecord(listingJson['data'])
      ? listingJson['data']
      : null;

  const rawChildren =
    listingData && Array.isArray(listingData['children'])
      ? listingData['children']
      : [];

  const posts: FeedPostItem[] = [];
  for (const child of rawChildren) {
    if (isRecord(child) && child['kind'] === 't3' && isRecord(child['data'])) {
      posts.push(serializeRedditPost(child['data']));
    }
  }

  const afterCursor = listingData ? getString(listingData, 'after') ?? null : null;
  const response: FeedResponse = {
    type: 'feed',
    subreddit: params.sort === 'best' && !params.query ? 'best' : params.subreddit,
    sort: params.sort,
    timeframe: params.timeframe,
    query: params.query,
    posts,
    nextCursor: afterCursor,
    hasMore: Boolean(afterCursor) && posts.length > 0,
    cached: false,
    fetchedAt: new Date().toISOString(),
    subredditInfo,
  };

  feedCache.set(cacheKey, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    data: response,
  });

  return response;
};

export const pullCliComments = async (
  postId: `t3_${string}`,
  limit = 15
): Promise<FeedCommentItem[]> => {
  const bareId = postId.replace(/^t3_/, '');
  const json = await devvitCurlJson(
    `https://oauth.reddit.com/comments/${encodeURIComponent(bareId)}.json?sort=top&limit=${limit}&depth=2&raw_json=1`
  );

  if (!Array.isArray(json) || json.length < 2) {
    return [];
  }

  const commentListing = json[1];
  if (
    !isRecord(commentListing) ||
    !isRecord(commentListing['data']) ||
    !Array.isArray(commentListing['data']['children'])
  ) {
    return [];
  }

  const results: FeedCommentItem[] = [];
  for (const child of commentListing['data']['children']) {
    if (!isRecord(child) || child['kind'] !== 't1' || !isRecord(child['data'])) {
      continue;
    }
    const data = child['data'];
    const replies = data['replies'];
    let replyCount = 0;
    if (
      isRecord(replies) &&
      isRecord(replies['data']) &&
      Array.isArray(replies['data']['children'])
    ) {
      replyCount = replies['data']['children'].length;
    }
    const createdUtc = getNumber(data, 'created_utc') ?? Date.now() / 1000;

    results.push({
      id: getString(data, 'name') ?? `t1_${getString(data, 'id') ?? ''}`,
      authorName: getString(data, 'author') ?? '[deleted]',
      body: getString(data, 'body') ?? '',
      score: getNumber(data, 'score') ?? 0,
      createdAt: new Date(createdUtc * 1000).toISOString(),
      permalink: getString(data, 'permalink') ?? '',
      stickied: getBoolean(data, 'stickied') ?? false,
      distinguishedBy: getString(data, 'distinguished'),
      replyCount,
    });
  }

  return results.slice(0, limit);
};
