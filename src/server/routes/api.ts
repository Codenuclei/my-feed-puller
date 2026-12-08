import { Hono } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type {
  ApiErrorResponse,
  FeedResponse,
  HealthResponse,
  InitResponse,
  MonitorListResponse,
  MonitorSyncResponse,
  PinnedSubredditsResponse,
  PostCommentsResponse,
  SearchResponse,
  SuggestResponse,
} from '../../shared/api';
import { parseSearchQueryParams } from '../../shared/searchParams';
import {
  clampLimit,
  getFeedConfig,
  getPinnedSubreddits,
  isPostTid,
  normalizeSubredditName,
  parseFeedSort,
  parseFeedTimeframe,
  pullPostComments,
  pullSubredditFeed,
  togglePinnedSubreddit,
} from '../core/feed';
import {
  addMonitoredSubreddits,
  getMonitorList,
  indexPostsIntoCentralStore,
  removeMonitoredSubreddit,
  searchCentralIndex,
  suggestCentralIndex,
  syncMonitoredSubreddits,
} from '../core/monitor';

const serverBootMs = Date.now();

export const api = new Hono();

api.get('/health', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const monitor = await getMonitorList(scopeSubreddit);
  return c.json<HealthResponse>({
    type: 'health',
    status: 'ok',
    mode: 'devvit',
    monitoredSubreddits: monitor.subreddits.length,
    indexedPosts: monitor.totalIndexedPosts,
    lastSyncedAt: monitor.lastUpdatedAt,
    uptimeSeconds: Math.floor((Date.now() - serverBootMs) / 1000),
  });
});

api.get('/init', async (c) => {
  const { postId, subredditName } = context;

  if (!postId) {
    return c.json<ApiErrorResponse>(
      {
        status: 'error',
        message: 'postId is required but missing from context',
      },
      400
    );
  }

  const activeSubreddit = subredditName ?? 'reddit';

  try {
    const [username, config, pinnedSubreddits] = await Promise.all([
      reddit.getCurrentUsername(),
      getFeedConfig(activeSubreddit),
      getPinnedSubreddits(activeSubreddit),
    ]);

    return c.json<InitResponse>({
      type: 'init',
      postId,
      currentSubreddit: activeSubreddit,
      username: username ?? 'anonymous',
      config,
      pinnedSubreddits,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? `Initialization failed: ${error.message}`
        : 'Unknown error during initialization';
    return c.json<ApiErrorResponse>({ status: 'error', message }, 500);
  }
});

api.get('/feed', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const rawSubreddit = c.req.query('subreddit');
  const sort = parseFeedSort(c.req.query('sort'));
  const timeframe = parseFeedTimeframe(c.req.query('timeframe'));
  const query = (c.req.query('query') ?? '').trim();
  const after = c.req.query('after')?.trim() || undefined;
  const limit = clampLimit(c.req.query('limit'), 20);
  const refresh = c.req.query('refresh') === '1';

  let subreddit = scopeSubreddit;
  if (rawSubreddit && rawSubreddit.trim().length > 0) {
    const normalized = normalizeSubredditName(rawSubreddit);
    if (!normalized) {
      return c.json<ApiErrorResponse>(
        {
          status: 'error',
          message:
            'Invalid subreddit name. Use 2-21 letters, numbers, or underscores.',
        },
        400
      );
    }
    subreddit = normalized;
  }

  if (after && !isPostTid(after)) {
    return c.json<ApiErrorResponse>(
      {
        status: 'error',
        message: 'Invalid pagination cursor.',
      },
      400
    );
  }

  try {
    const feed = await pullSubredditFeed({
      subreddit,
      sort,
      timeframe,
      query,
      after,
      limit,
      refresh,
    });

    if (!feed.cached && feed.posts.length > 0) {
      await indexPostsIntoCentralStore(feed.posts).catch(() => undefined);
    }

    return c.json<FeedResponse>(feed);
  } catch (error) {
    const message =
      error instanceof Error
        ? `Failed to pull r/${subreddit} feed: ${error.message}`
        : `Failed to pull r/${subreddit} feed`;
    return c.json<ApiErrorResponse>({ status: 'error', message }, 502);
  }
});

api.get('/monitor', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const list = await getMonitorList(scopeSubreddit);
  return c.json<MonitorListResponse>(list);
});

api.post('/monitor', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  try {
    const body: unknown = await c.req.json();
    const candidates: string[] = [];
    let shouldSync = true;

    if (typeof body === 'object' && body !== null) {
      if ('subreddit' in body && typeof body.subreddit === 'string') {
        candidates.push(body.subreddit);
      }
      if ('subreddits' in body && Array.isArray(body.subreddits)) {
        for (const item of body.subreddits) {
          if (typeof item === 'string') candidates.push(item);
        }
      }
      if ('sync' in body && body.sync === false) {
        shouldSync = false;
      }
    }

    const validNames = candidates
      .map(normalizeSubredditName)
      .filter((item): item is string => item !== null);

    if (validNames.length === 0) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Provide one or more valid subreddit names.' },
        400
      );
    }

    await addMonitoredSubreddits(scopeSubreddit, validNames);
    if (shouldSync) {
      await syncMonitoredSubreddits(scopeSubreddit, validNames);
    }

    const updated = await getMonitorList(scopeSubreddit);
    return c.json<MonitorListResponse>(updated);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to update monitor list';
    return c.json<ApiErrorResponse>({ status: 'error', message }, 400);
  }
});

api.delete('/monitor/:subreddit', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const raw = c.req.param('subreddit');
  const purge = c.req.query('purge') === '1';

  if (!normalizeSubredditName(raw)) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'Invalid subreddit name.' },
      400
    );
  }

  await removeMonitoredSubreddit(scopeSubreddit, raw, purge);
  const updated = await getMonitorList(scopeSubreddit);
  return c.json<MonitorListResponse>(updated);
});

api.post('/monitor/sync', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  let targetNames: string[] | undefined;

  try {
    const body: unknown = await c.req.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'subreddits' in body &&
      Array.isArray(body.subreddits)
    ) {
      targetNames = body.subreddits.filter(
        (item): item is string => typeof item === 'string'
      );
    }
  } catch {
    // Empty body syncs all enabled monitored subreddits
  }

  const result = await syncMonitoredSubreddits(scopeSubreddit, targetNames);
  return c.json<MonitorSyncResponse>(result);
});

api.get('/search', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const opts = parseSearchQueryParams((key) => c.req.query(key));
  const result = await searchCentralIndex(opts, scopeSubreddit);
  return c.json<SearchResponse>(result);
});

api.get('/search/suggest', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';
  const prefix = c.req.query('q') ?? c.req.query('prefix') ?? '';
  const limit = clampLimit(c.req.query('limit'), 8);
  const result = await suggestCentralIndex(prefix, limit, scopeSubreddit);
  return c.json<SuggestResponse>(result);
});

api.get('/posts/:postId/comments', async (c) => {
  const rawPostId = c.req.param('postId');
  const postId = rawPostId.startsWith('t3_') ? rawPostId : `t3_${rawPostId}`;

  if (!isPostTid(postId)) {
    return c.json<ApiErrorResponse>(
      {
        status: 'error',
        message: 'Invalid Reddit post ID.',
      },
      400
    );
  }

  const limit = clampLimit(c.req.query('limit'), 15);

  try {
    const comments = await pullPostComments(postId, limit);
    return c.json<PostCommentsResponse>({
      type: 'comments',
      postId,
      comments,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? `Failed to load comments: ${error.message}`
        : 'Failed to load comments';
    return c.json<ApiErrorResponse>({ status: 'error', message }, 502);
  }
});

api.post('/pinned/toggle', async (c) => {
  const scopeSubreddit = context.subredditName ?? 'reddit';

  try {
    const body: unknown = await c.req.json();
    const rawSub =
      typeof body === 'object' &&
      body !== null &&
      'subreddit' in body &&
      typeof body.subreddit === 'string'
        ? body.subreddit
        : '';

    const normalized = normalizeSubredditName(rawSub);
    if (!normalized) {
      return c.json<ApiErrorResponse>(
        {
          status: 'error',
          message: 'Provide a valid subreddit name to pin or unpin.',
        },
        400
      );
    }

    const pinnedSubreddits = await togglePinnedSubreddit(
      scopeSubreddit,
      normalized
    );

    return c.json<PinnedSubredditsResponse>({
      type: 'pinned',
      pinnedSubreddits,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? `Failed to update pinned subreddits: ${error.message}`
        : 'Failed to update pinned subreddits';
    return c.json<ApiErrorResponse>({ status: 'error', message }, 400);
  }
});
