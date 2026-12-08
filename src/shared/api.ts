export type FeedSort =
  | 'hot'
  | 'new'
  | 'top'
  | 'rising'
  | 'controversial'
  | 'best';

export type FeedTimeframe = 'hour' | 'day' | 'week' | 'month' | 'year' | 'all';

export type SearchSort = 'relevance' | 'score' | 'new' | 'comments' | 'hot';

export type PostKindFilter = 'all' | 'self' | 'link';

export type FeedPostItem = {
  id: string;
  title: string;
  authorName: string;
  subredditName: string;
  permalink: string;
  url: string;
  domain: string;
  score: number;
  numberOfComments: number;
  createdAt: string;
  body?: string | undefined;
  thumbnailUrl?: string | undefined;
  previewImageUrl?: string | undefined;
  flairText?: string | undefined;
  flairBgColor?: string | undefined;
  flairTextColor?: string | undefined;
  stickied: boolean;
  nsfw: boolean;
  spoiler: boolean;
  locked: boolean;
  isSelf: boolean;
};

export type FeedCommentItem = {
  id: string;
  authorName: string;
  body: string;
  score: number;
  createdAt: string;
  permalink: string;
  stickied: boolean;
  distinguishedBy?: string | undefined;
  replyCount: number;
};

export type SubredditSummary = {
  name: string;
  title?: string | undefined;
  description?: string | undefined;
  subscribersCount?: number | undefined;
  activeCount?: number | undefined;
  nsfw?: boolean | undefined;
};

export type FeedConfig = {
  defaultSubreddit: string;
  defaultSort: FeedSort;
  defaultLimit: number;
};

export type InitResponse = {
  type: 'init';
  postId: string;
  currentSubreddit: string;
  username: string;
  config: FeedConfig;
  pinnedSubreddits: string[];
};

export type FeedResponse = {
  type: 'feed';
  subreddit: string;
  sort: FeedSort;
  timeframe: FeedTimeframe;
  query: string;
  posts: FeedPostItem[];
  nextCursor: string | null;
  hasMore: boolean;
  cached: boolean;
  fetchedAt: string;
  subredditInfo?: SubredditSummary | undefined;
};

export type PostCommentsResponse = {
  type: 'comments';
  postId: string;
  comments: FeedCommentItem[];
};

export type PinnedSubredditsResponse = {
  type: 'pinned';
  pinnedSubreddits: string[];
};

export type MonitoredSubreddit = {
  name: string;
  enabled: boolean;
  addedAt: string;
  lastSyncedAt: string | null;
  postCount: number;
  subscribersCount?: number | undefined;
  lastError?: string | undefined;
};

export type MonitorListResponse = {
  type: 'monitor-list';
  subreddits: MonitoredSubreddit[];
  totalIndexedPosts: number;
  lastUpdatedAt: string | null;
};

export type MonitorSyncResult = {
  subreddit: string;
  fetched: number;
  upserted: number;
  durationMs: number;
  error?: string | undefined;
};

export type MonitorSyncResponse = {
  type: 'monitor-sync';
  results: MonitorSyncResult[];
  totalIndexedPosts: number;
  tookMs: number;
};

export type FacetBucket = {
  value: string;
  count: number;
};

export type SearchFacets = {
  subreddits: FacetBucket[];
  domains: FacetBucket[];
  flairs: FacetBucket[];
  authors: FacetBucket[];
  kinds: {
    self: number;
    link: number;
  };
};

export type SearchResultItem = {
  post: FeedPostItem;
  relevanceScore: number;
  matchedFields: string[];
  snippet: string;
  highlightedTitle: string;
};

export type SearchResponse = {
  type: 'search';
  query: string;
  normalizedQuery: string;
  sort: SearchSort;
  timeframe: FeedTimeframe;
  totalMatches: number;
  totalIndexedPosts: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  fuzzyApplied: boolean;
  tookMs: number;
  results: SearchResultItem[];
  facets: SearchFacets;
};

export type SuggestItem = {
  text: string;
  kind: 'term' | 'subreddit' | 'author' | 'domain' | 'title';
  score: number;
  subreddit?: string | undefined;
  postId?: string | undefined;
};

export type SuggestResponse = {
  type: 'suggest';
  prefix: string;
  tookMs: number;
  suggestions: SuggestItem[];
};

export type HealthResponse = {
  type: 'health';
  status: 'ok';
  mode: 'devvit' | 'cli-server';
  monitoredSubreddits: number;
  indexedPosts: number;
  lastSyncedAt: string | null;
  uptimeSeconds: number;
};

export type ApiErrorResponse = {
  status: 'error';
  message: string;
};
