import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiErrorResponse,
  FeedCommentItem,
  FeedPostItem,
  FeedResponse,
  FeedSort,
  FeedTimeframe,
  InitResponse,
  MonitorListResponse,
  MonitorSyncResponse,
  MonitoredSubreddit,
  PinnedSubredditsResponse,
  PostCommentsResponse,
  PostKindFilter,
  SearchResponse,
  SearchSort,
  SubredditSummary,
  SuggestItem,
  SuggestResponse,
} from '../../shared/api';

type FeedQueryState = {
  subreddit: string;
  sort: FeedSort;
  timeframe: FeedTimeframe;
  query: string;
  limit: number;
};

type FeedState = {
  initialized: boolean;
  username: string;
  currentSubreddit: string;
  pinnedSubreddits: string[];
  posts: FeedPostItem[];
  subredditInfo?: SubredditSummary | undefined;
  nextCursor: string | null;
  hasMore: boolean;
  cached: boolean;
  fetchedAt: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
};

export type CentralSearchQueryState = {
  query: string;
  subreddit: string;
  sort: SearchSort;
  timeframe: FeedTimeframe;
  kind: PostKindFilter;
  minScore: string;
  domain: string;
};

type CentralSearchState = {
  response: SearchResponse | null;
  loading: boolean;
  error: string | null;
  monitored: MonitoredSubreddit[];
  totalIndexedPosts: number;
  lastUpdatedAt: string | null;
  syncing: boolean;
  suggestions: SuggestItem[];
};

const isApiError = (value: unknown): value is ApiErrorResponse =>
  typeof value === 'object' &&
  value !== null &&
  'status' in value &&
  value.status === 'error' &&
  'message' in value &&
  typeof value.message === 'string';

const isInitResponse = (value: unknown): value is InitResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'init';

const isFeedResponse = (value: unknown): value is FeedResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'feed';

const isCommentsResponse = (value: unknown): value is PostCommentsResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'comments';

const isPinnedResponse = (value: unknown): value is PinnedSubredditsResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'pinned';

const isMonitorListResponse = (value: unknown): value is MonitorListResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'monitor-list';

const isMonitorSyncResponse = (value: unknown): value is MonitorSyncResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'monitor-sync';

const isSearchResponse = (value: unknown): value is SearchResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'search';

const isSuggestResponse = (value: unknown): value is SuggestResponse =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  value.type === 'suggest';

export const useFeed = () => {
  const [queryState, setQueryState] = useState<FeedQueryState>({
    subreddit: 'reddit',
    sort: 'hot',
    timeframe: 'day',
    query: '',
    limit: 20,
  });

  const [state, setState] = useState<FeedState>({
    initialized: false,
    username: 'anonymous',
    currentSubreddit: 'reddit',
    pinnedSubreddits: [],
    posts: [],
    subredditInfo: undefined,
    nextCursor: null,
    hasMore: false,
    cached: false,
    fetchedAt: null,
    loading: true,
    loadingMore: false,
    error: null,
  });

  const [centralQuery, setCentralQuery] = useState<CentralSearchQueryState>({
    query: '',
    subreddit: '',
    sort: 'relevance',
    timeframe: 'all',
    kind: 'all',
    minScore: '',
    domain: '',
  });

  const [centralState, setCentralState] = useState<CentralSearchState>({
    response: null,
    loading: false,
    error: null,
    monitored: [],
    totalIndexedPosts: 0,
    lastUpdatedAt: null,
    syncing: false,
    suggestions: [],
  });

  const [commentsByPost, setCommentsByPost] = useState<
    Record<string, FeedCommentItem[]>
  >({});
  const [commentsLoadingPostId, setCommentsLoadingPostId] = useState<
    string | null
  >(null);
  const [commentsError, setCommentsError] = useState<string | null>(null);

  const activeRequestRef = useRef(0);
  const activeSearchRef = useRef(0);

  const fetchFeed = useCallback(
    async (
      params: FeedQueryState,
      options?: { after?: string | undefined; refresh?: boolean | undefined }
    ) => {
      const requestId = ++activeRequestRef.current;
      const isAppending = Boolean(options?.after);

      setState((prev) => ({
        ...prev,
        loading: isAppending ? prev.loading : true,
        loadingMore: isAppending,
        error: null,
      }));

      try {
        const searchParams = new URLSearchParams({
          subreddit: params.subreddit,
          sort: params.sort,
          timeframe: params.timeframe,
          limit: String(params.limit),
        });
        if (params.query.trim().length > 0) {
          searchParams.set('query', params.query.trim());
        }
        if (options?.after) {
          searchParams.set('after', options.after);
        }
        if (options?.refresh) {
          searchParams.set('refresh', '1');
        }

        const res = await fetch(`/api/feed?${searchParams.toString()}`);
        const json: unknown = await res.json();

        if (requestId !== activeRequestRef.current) return;

        if (!res.ok || isApiError(json)) {
          const message = isApiError(json)
            ? json.message
            : `Failed to fetch feed (HTTP ${res.status})`;
          setState((prev) => ({
            ...prev,
            loading: false,
            loadingMore: false,
            error: message,
          }));
          return;
        }

        if (!isFeedResponse(json)) {
          throw new Error('Unexpected feed payload');
        }

        setState((prev) => {
          const mergedPosts = isAppending
            ? [
                ...prev.posts,
                ...json.posts.filter(
                  (nextItem) =>
                    !prev.posts.some((existing) => existing.id === nextItem.id)
                ),
              ]
            : json.posts;

          return {
            ...prev,
            posts: mergedPosts,
            subredditInfo: isAppending
              ? prev.subredditInfo
              : json.subredditInfo,
            nextCursor: json.nextCursor,
            hasMore: json.hasMore,
            cached: json.cached,
            fetchedAt: json.fetchedAt,
            loading: false,
            loadingMore: false,
            error: null,
          };
        });
      } catch (err) {
        if (requestId !== activeRequestRef.current) return;
        const message =
          err instanceof Error ? err.message : 'Unable to pull Reddit feed';
        setState((prev) => ({
          ...prev,
          loading: false,
          loadingMore: false,
          error: message,
        }));
      }
    },
    []
  );

  const loadMonitorList = useCallback(async () => {
    try {
      const res = await fetch('/api/monitor');
      const json: unknown = await res.json();
      if (res.ok && isMonitorListResponse(json)) {
        setCentralState((prev) => ({
          ...prev,
          monitored: json.subreddits,
          totalIndexedPosts: json.totalIndexedPosts,
          lastUpdatedAt: json.lastUpdatedAt,
        }));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const runCentralSearch = useCallback(
    async (params: CentralSearchQueryState, offset = 0) => {
      const searchId = ++activeSearchRef.current;
      setCentralState((prev) => ({
        ...prev,
        loading: true,
        error: null,
      }));

      try {
        const sp = new URLSearchParams({
          sort: params.sort,
          timeframe: params.timeframe,
          kind: params.kind,
          offset: String(offset),
          limit: '25',
        });
        if (params.query.trim()) sp.set('q', params.query.trim());
        if (params.subreddit.trim()) {
          sp.set('subreddit', params.subreddit.trim());
        }
        if (params.minScore.trim()) {
          sp.set('minScore', params.minScore.trim());
        }
        if (params.domain.trim()) sp.set('domain', params.domain.trim());

        const res = await fetch(`/api/search?${sp.toString()}`);
        const json: unknown = await res.json();

        if (searchId !== activeSearchRef.current) return;

        if (!res.ok || !isSearchResponse(json)) {
          const message = isApiError(json)
            ? json.message
            : `Search failed (HTTP ${res.status})`;
          setCentralState((prev) => ({
            ...prev,
            loading: false,
            error: message,
          }));
          return;
        }

        setCentralState((prev) => ({
          ...prev,
          response: json,
          totalIndexedPosts: json.totalIndexedPosts,
          loading: false,
          error: null,
        }));
      } catch (err) {
        if (searchId !== activeSearchRef.current) return;
        setCentralState((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : 'Search request failed',
        }));
      }
    },
    []
  );

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const res = await fetch('/api/init');
        const json: unknown = await res.json();

        if (!res.ok || !isInitResponse(json)) {
          const errMessage = isApiError(json)
            ? json.message
            : `Init failed (HTTP ${res.status})`;
          setState((prev) => ({
            ...prev,
            initialized: true,
            loading: false,
            error: errMessage,
          }));
          return;
        }

        const initialQuery: FeedQueryState = {
          subreddit: json.config.defaultSubreddit,
          sort: json.config.defaultSort,
          timeframe: 'day',
          query: '',
          limit: json.config.defaultLimit,
        };

        setQueryState(initialQuery);
        setState((prev) => ({
          ...prev,
          initialized: true,
          username: json.username,
          currentSubreddit: json.currentSubreddit,
          pinnedSubreddits: json.pinnedSubreddits,
        }));

        await Promise.all([fetchFeed(initialQuery), loadMonitorList()]);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to initialize app';
        setState((prev) => ({
          ...prev,
          initialized: true,
          loading: false,
          error: message,
        }));
      }
    };

    void bootstrap();
  }, [fetchFeed, loadMonitorList]);

  const updateCentralQuery = useCallback(
    (patch: Partial<CentralSearchQueryState>, offset = 0) => {
      setCentralQuery((prev) => {
        const next = { ...prev, ...patch };
        void runCentralSearch(next, offset);
        return next;
      });
    },
    [runCentralSearch]
  );

  const fetchSuggestions = useCallback(async (prefix: string) => {
    try {
      const res = await fetch(
        `/api/search/suggest?q=${encodeURIComponent(prefix)}&limit=6`
      );
      const json: unknown = await res.json();
      if (res.ok && isSuggestResponse(json)) {
        setCentralState((prev) => ({
          ...prev,
          suggestions: json.suggestions,
        }));
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const addMonitoredSubreddit = useCallback(
    async (subreddit: string) => {
      setCentralState((prev) => ({ ...prev, syncing: true }));
      try {
        const res = await fetch('/api/monitor', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subreddit, sync: true }),
        });
        const json: unknown = await res.json();
        if (res.ok && isMonitorListResponse(json)) {
          setCentralState((prev) => ({
            ...prev,
            monitored: json.subreddits,
            totalIndexedPosts: json.totalIndexedPosts,
            lastUpdatedAt: json.lastUpdatedAt,
            syncing: false,
          }));
          void runCentralSearch(centralQuery);
          return true;
        }
      } catch {
        // Ignore
      }
      setCentralState((prev) => ({ ...prev, syncing: false }));
      return false;
    },
    [centralQuery, runCentralSearch]
  );

  const removeMonitoredSubreddit = useCallback(
    async (subreddit: string) => {
      try {
        const res = await fetch(
          `/api/monitor/${encodeURIComponent(subreddit)}?purge=1`,
          { method: 'DELETE' }
        );
        const json: unknown = await res.json();
        if (res.ok && isMonitorListResponse(json)) {
          setCentralState((prev) => ({
            ...prev,
            monitored: json.subreddits,
            totalIndexedPosts: json.totalIndexedPosts,
            lastUpdatedAt: json.lastUpdatedAt,
          }));
          void runCentralSearch(centralQuery);
        }
      } catch {
        // Ignore
      }
    },
    [centralQuery, runCentralSearch]
  );

  const syncMonitored = useCallback(async () => {
    setCentralState((prev) => ({ ...prev, syncing: true }));
    try {
      const res = await fetch('/api/monitor/sync', { method: 'POST' });
      const json: unknown = await res.json();
      if (res.ok && isMonitorSyncResponse(json)) {
        await loadMonitorList();
        await runCentralSearch(centralQuery);
        setCentralState((prev) => ({ ...prev, syncing: false }));
        return json;
      }
    } catch {
      // Ignore
    }
    setCentralState((prev) => ({ ...prev, syncing: false }));
    return null;
  }, [centralQuery, loadMonitorList, runCentralSearch]);

  const updateFeedQuery = useCallback(
    (patch: Partial<FeedQueryState>, refresh = false) => {
      setQueryState((prev) => {
        const next: FeedQueryState = {
          ...prev,
          ...patch,
        };
        void fetchFeed(next, { refresh });
        return next;
      });
    },
    [fetchFeed]
  );

  const loadMore = useCallback(() => {
    if (!state.nextCursor || state.loadingMore || state.loading) return;
    void fetchFeed(queryState, { after: state.nextCursor });
  }, [
    fetchFeed,
    queryState,
    state.loading,
    state.loadingMore,
    state.nextCursor,
  ]);

  const refreshFeed = useCallback(() => {
    void fetchFeed(queryState, { refresh: true });
  }, [fetchFeed, queryState]);

  const togglePinSubreddit = useCallback(async (subreddit: string) => {
    try {
      const res = await fetch('/api/pinned/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subreddit }),
      });
      const json: unknown = await res.json();
      if (!res.ok || !isPinnedResponse(json)) {
        return null;
      }
      setState((prev) => ({
        ...prev,
        pinnedSubreddits: json.pinnedSubreddits,
      }));
      return json.pinnedSubreddits;
    } catch {
      return null;
    }
  }, []);

  const loadComments = useCallback(
    async (postId: string, force = false) => {
      if (!force && commentsByPost[postId]) {
        return;
      }
      setCommentsLoadingPostId(postId);
      setCommentsError(null);
      try {
        const res = await fetch(
          `/api/posts/${encodeURIComponent(postId)}/comments?limit=15`
        );
        const json: unknown = await res.json();
        if (!res.ok || !isCommentsResponse(json)) {
          const message = isApiError(json)
            ? json.message
            : `Failed to fetch comments (HTTP ${res.status})`;
          setCommentsError(message);
          setCommentsLoadingPostId(null);
          return;
        }
        setCommentsByPost((prev) => ({
          ...prev,
          [postId]: json.comments,
        }));
        setCommentsLoadingPostId(null);
      } catch (err) {
        setCommentsError(
          err instanceof Error ? err.message : 'Failed to load comments'
        );
        setCommentsLoadingPostId(null);
      }
    },
    [commentsByPost]
  );

  return {
    queryState,
    state,
    centralQuery,
    centralState,
    commentsByPost,
    commentsLoadingPostId,
    commentsError,
    updateFeedQuery,
    loadMore,
    refreshFeed,
    togglePinSubreddit,
    loadComments,
    updateCentralQuery,
    runCentralSearch,
    fetchSuggestions,
    addMonitoredSubreddit,
    removeMonitoredSubreddit,
    syncMonitored,
  };
};
