import type { Comment, Listing, Post } from '@devvit/web/server';
import { reddit, redis } from '@devvit/web/server';
import type {
  FeedCommentItem,
  FeedConfig,
  FeedPostItem,
  FeedResponse,
  FeedSort,
  FeedTimeframe,
  SubredditSummary,
} from '../../shared/api';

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

const CACHE_TTL_MS = 60_000;
const MAX_PINNED_SUBREDDITS = 12;

export const isPostTid = (value: string): value is `t3_${string}` =>
  /^t3_[a-z0-9]+$/i.test(value);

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
  const match = VALID_SORTS.find((item) => item === lower);
  return match ?? 'hot';
};

export const parseFeedTimeframe = (raw: string | undefined): FeedTimeframe => {
  if (!raw) return 'day';
  const lower = raw.toLowerCase();
  const match = VALID_TIMEFRAMES.find((item) => item === lower);
  return match ?? 'day';
};

export const clampLimit = (
  raw: string | number | undefined,
  fallback = 20
): number => {
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(5, Math.min(50, Math.round(parsed)));
};

const extractDomain = (url: string, subredditName: string): string => {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return `self.${subredditName}`;
  }
};

export const serializePost = (post: Post): FeedPostItem => {
  const validGalleryImage = post.gallery.find(
    (media) => media.status === 1 && Boolean(media.url)
  );
  const thumbnailUrl = post.thumbnail?.url;
  const previewImageUrl = validGalleryImage?.url ?? thumbnailUrl;
  const isSelf =
    post.url.includes(post.permalink) ||
    (!post.url.startsWith('http') && Boolean(post.body));

  return {
    id: post.id,
    title: post.title,
    authorName: post.authorName,
    subredditName: post.subredditName,
    permalink: post.permalink,
    url: post.url,
    domain: isSelf
      ? `self.${post.subredditName}`
      : extractDomain(post.url, post.subredditName),
    score: post.score,
    numberOfComments: post.numberOfComments,
    createdAt: post.createdAt.toISOString(),
    body: post.body,
    thumbnailUrl,
    previewImageUrl,
    flairText: post.flair?.text,
    flairBgColor: post.flair?.backgroundColor,
    flairTextColor: post.flair?.textColor,
    stickied: post.stickied,
    nsfw: post.nsfw,
    spoiler: post.spoiler,
    locked: post.locked,
    isSelf,
  };
};

export const serializeComment = (comment: Comment): FeedCommentItem => ({
  id: comment.id,
  authorName: comment.authorName,
  body: comment.body,
  score: comment.score,
  createdAt: comment.createdAt.toISOString(),
  permalink: comment.permalink,
  stickied: comment.stickied,
  distinguishedBy: comment.distinguishedBy,
  replyCount: comment.replies.children.length,
});

const toSearchSort = (
  sort: FeedSort
): 'relevance' | 'hot' | 'top' | 'new' | 'comments' => {
  if (sort === 'new' || sort === 'top' || sort === 'hot') {
    return sort;
  }
  return 'relevance';
};

type FetchFeedParams = {
  subreddit: string;
  sort: FeedSort;
  timeframe: FeedTimeframe;
  query: string;
  after?: string | undefined;
  limit: number;
  refresh?: boolean | undefined;
};

const buildListing = (params: FetchFeedParams): Listing<Post> => {
  const { subreddit, sort, timeframe, query, after, limit } = params;
  const baseOpts = {
    limit,
    pageSize: limit,
    ...(after ? { after } : {}),
  };

  if (query.length > 0) {
    return reddit.searchPosts({
      ...baseOpts,
      query,
      subredditName: subreddit,
      sort: toSearchSort(sort),
      timeframe,
    });
  }

  switch (sort) {
    case 'new':
      return reddit.getNewPosts({ ...baseOpts, subredditName: subreddit });
    case 'top':
      return reddit.getTopPosts({
        ...baseOpts,
        subredditName: subreddit,
        timeframe,
      });
    case 'rising':
      return reddit.getRisingPosts({ ...baseOpts, subredditName: subreddit });
    case 'controversial':
      return reddit.getControversialPosts({
        ...baseOpts,
        subredditName: subreddit,
        timeframe,
      });
    case 'best':
      return reddit.getBestPosts(baseOpts);
    case 'hot':
    default:
      return reddit.getHotPosts({ ...baseOpts, subredditName: subreddit });
  }
};

const fetchSubredditSummary = async (
  subreddit: string,
  sort: FeedSort
): Promise<SubredditSummary | undefined> => {
  const lower = subreddit.toLowerCase();
  if (sort === 'best' || lower === 'all' || lower === 'popular') {
    return undefined;
  }

  try {
    const info = await reddit.getSubredditInfoByName(subreddit);
    if (!info.name) return undefined;
    return {
      name: info.name,
      title: info.title,
      description: info.description?.markdown,
      subscribersCount: info.subscribersCount,
      activeCount: info.activeCount,
      nsfw: info.isNsfw,
    };
  } catch {
    return undefined;
  }
};

const makeCacheKey = (params: FetchFeedParams): string =>
  [
    'feed:v1',
    params.subreddit.toLowerCase(),
    params.sort,
    params.timeframe,
    encodeURIComponent(params.query.toLowerCase()),
    params.after ?? 'first',
    String(params.limit),
  ].join(':');

const isCachedFeedResponse = (value: unknown): value is FeedResponse => {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'type' in value &&
    value.type === 'feed' &&
    'posts' in value &&
    Array.isArray(value.posts)
  );
};

export const pullSubredditFeed = async (
  params: FetchFeedParams
): Promise<FeedResponse> => {
  const cacheKey = makeCacheKey(params);

  if (!params.refresh) {
    try {
      const cachedRaw = await redis.get(cacheKey);
      if (cachedRaw) {
        const parsed: unknown = JSON.parse(cachedRaw);
        if (isCachedFeedResponse(parsed)) {
          return {
            ...parsed,
            cached: true,
          };
        }
      }
    } catch {
      // Ignore cache read failures and fetch live data
    }
  }

  const listing = buildListing(params);
  const [posts, subredditInfo] = await Promise.all([
    listing.get(params.limit),
    params.after
      ? Promise.resolve(undefined)
      : fetchSubredditSummary(params.subreddit, params.sort),
  ]);

  const serializedPosts = posts.map(serializePost);
  const lastPost = serializedPosts[serializedPosts.length - 1];
  const hasMore = listing.hasMore && serializedPosts.length > 0;

  const response: FeedResponse = {
    type: 'feed',
    subreddit: params.sort === 'best' && !params.query ? 'best' : params.subreddit,
    sort: params.sort,
    timeframe: params.timeframe,
    query: params.query,
    posts: serializedPosts,
    nextCursor: hasMore && lastPost ? lastPost.id : null,
    hasMore,
    cached: false,
    fetchedAt: new Date().toISOString(),
    subredditInfo,
  };

  try {
    await redis.set(cacheKey, JSON.stringify(response), {
      expiration: new Date(Date.now() + CACHE_TTL_MS),
    });
  } catch {
    // Non-fatal if cache write fails
  }

  return response;
};

export const pullPostComments = async (
  postId: `t3_${string}`,
  limit = 20
): Promise<FeedCommentItem[]> => {
  const comments = await reddit
    .getComments({
      postId,
      sort: 'top',
      depth: 2,
      limit,
      pageSize: limit,
    })
    .get(limit);

  return comments.map(serializeComment);
};

const configKey = (subredditName: string): string =>
  `config:feed:${subredditName.toLowerCase()}`;

const pinnedKey = (subredditName: string): string =>
  `pinned:subreddits:${subredditName.toLowerCase()}`;

const isFeedConfig = (value: unknown): value is FeedConfig => {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'defaultSubreddit' in value &&
    typeof value.defaultSubreddit === 'string' &&
    'defaultSort' in value &&
    typeof value.defaultSort === 'string' &&
    'defaultLimit' in value &&
    typeof value.defaultLimit === 'number'
  );
};

export const getFeedConfig = async (
  subredditName: string
): Promise<FeedConfig> => {
  const fallback: FeedConfig = {
    defaultSubreddit: subredditName,
    defaultSort: 'hot',
    defaultLimit: 20,
  };

  try {
    const raw = await redis.get(configKey(subredditName));
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!isFeedConfig(parsed)) return fallback;
    const normalizedSub = normalizeSubredditName(parsed.defaultSubreddit);
    return {
      defaultSubreddit: normalizedSub ?? subredditName,
      defaultSort: parseFeedSort(parsed.defaultSort),
      defaultLimit: clampLimit(parsed.defaultLimit, 20),
    };
  } catch {
    return fallback;
  }
};

export const saveFeedConfig = async (
  subredditName: string,
  nextConfig: FeedConfig
): Promise<FeedConfig> => {
  const sanitized: FeedConfig = {
    defaultSubreddit:
      normalizeSubredditName(nextConfig.defaultSubreddit) ?? subredditName,
    defaultSort: parseFeedSort(nextConfig.defaultSort),
    defaultLimit: clampLimit(nextConfig.defaultLimit, 20),
  };

  await redis.set(configKey(subredditName), JSON.stringify(sanitized));
  return sanitized;
};

const defaultPinnedList = (subredditName: string): string[] => {
  const seeds = [
    subredditName,
    'announcements',
    'devvit',
    'technology',
    'programming',
    'popular',
  ];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of seeds) {
    const normalized = normalizeSubredditName(name);
    if (normalized && !seen.has(normalized.toLowerCase())) {
      seen.add(normalized.toLowerCase());
      result.push(normalized);
    }
  }
  return result;
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const getPinnedSubreddits = async (
  subredditName: string
): Promise<string[]> => {
  try {
    const raw = await redis.get(pinnedKey(subredditName));
    if (!raw) return defaultPinnedList(subredditName);
    const parsed: unknown = JSON.parse(raw);
    if (!isStringArray(parsed) || parsed.length === 0) {
      return defaultPinnedList(subredditName);
    }
    return parsed;
  } catch {
    return defaultPinnedList(subredditName);
  }
};

export const togglePinnedSubreddit = async (
  scopeSubreddit: string,
  targetSubreddit: string
): Promise<string[]> => {
  const normalizedTarget = normalizeSubredditName(targetSubreddit);
  const current = await getPinnedSubreddits(scopeSubreddit);
  if (!normalizedTarget) return current;

  const targetLower = normalizedTarget.toLowerCase();
  const exists = current.some((item) => item.toLowerCase() === targetLower);
  const updated = exists
    ? current.filter((item) => item.toLowerCase() !== targetLower)
    : [normalizedTarget, ...current].slice(0, MAX_PINNED_SUBREDDITS);

  await redis.set(pinnedKey(scopeSubreddit), JSON.stringify(updated));
  return updated;
};
