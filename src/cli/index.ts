import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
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
} from '../shared/api';
import { parseSearchSort } from '../shared/searchEngine';
import { parseSearchQueryParams } from '../shared/searchParams';
import { parseMinimalIngressEnvelope } from '../shared/dockyard';
import { CentralFeedStore } from './centralStore';
import {
  clampLimit,
  getCliUsername,
  isPostTid,
  normalizeSubredditName,
  parseFeedSort,
  parseFeedTimeframe,
  pullCliComments,
  pullCliFeed,
} from './redditCliClient';

type MonitorCommand = 'list' | 'add' | 'remove' | 'sync';

type CliOptions = {
  subreddit: string;
  sort: string;
  timeframe: string | undefined;
  query: string;
  after?: string | undefined;
  limit: number;
  offset: number;
  commentsPostId?: string | undefined;
  searchQuery?: string | undefined;
  suggestPrefix?: string | undefined;
  monitorAction?: MonitorCommand | undefined;
  monitorTargets: string[];
  minScore?: number | undefined;
  author?: string | undefined;
  domain?: string | undefined;
  json: boolean;
  serveMode: boolean;
  port: number;
  help: boolean;
};

const parseMonitorCommand = (raw: string | undefined): MonitorCommand | undefined => {
  if (raw === 'list' || raw === 'add' || raw === 'remove' || raw === 'sync') {
    return raw;
  }
  return undefined;
};

const parseCliArgs = (argv: string[]): CliOptions => {
  const opts: CliOptions = {
    subreddit: 'devvit',
    sort: 'hot',
    timeframe: undefined,
    query: '',
    limit: 10,
    offset: 0,
    monitorTargets: [],
    json: false,
    serveMode: false,
    port: 8787,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-s':
      case '--subreddit':
        if (next) {
          opts.subreddit = next;
          i++;
        }
        break;
      case '--sort':
        if (next) {
          opts.sort = next;
          i++;
        }
        break;
      case '-t':
      case '--timeframe':
        if (next) {
          opts.timeframe = next;
          i++;
        }
        break;
      case '-q':
      case '--query':
        if (next) {
          opts.query = next;
          i++;
        }
        break;
      case '--search':
        if (next !== undefined) {
          opts.searchQuery = next;
          i++;
        }
        break;
      case '--suggest':
        if (next !== undefined) {
          opts.suggestPrefix = next;
          i++;
        }
        break;
      case '--monitor':
        opts.monitorAction = parseMonitorCommand(next) ?? 'list';
        if (parseMonitorCommand(next)) {
          i++;
          while (i + 1 < argv.length && !argv[i + 1]?.startsWith('-')) {
            const target = argv[i + 1];
            if (target) opts.monitorTargets.push(target);
            i++;
          }
        }
        break;
      case '--min-score':
        if (next) {
          const val = Number(next);
          if (Number.isFinite(val)) opts.minScore = val;
          i++;
        }
        break;
      case '--author':
        if (next) {
          opts.author = next;
          i++;
        }
        break;
      case '--domain':
        if (next) {
          opts.domain = next;
          i++;
        }
        break;
      case '--after':
        if (next) {
          opts.after = next;
          i++;
        }
        break;
      case '--offset':
        if (next) {
          const val = Number(next);
          if (Number.isFinite(val) && val >= 0) opts.offset = Math.floor(val);
          i++;
        }
        break;
      case '-n':
      case '--limit':
        if (next) {
          opts.limit = clampLimit(next, 10);
          i++;
        }
        break;
      case '-c':
      case '--comments':
        if (next) {
          opts.commentsPostId = next;
          i++;
        }
        break;
      case '--json':
        opts.json = true;
        break;
      case '--serve':
        opts.serveMode = true;
        break;
      case '-p':
      case '--port':
        if (next) {
          const parsedPort = Number(next);
          if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536) {
            opts.port = parsedPort;
          }
          i++;
        }
        break;
      default:
        break;
    }
  }

  return opts;
};

const printHelp = (): void => {
  console.log(`Reddit API Feed Puller & Search Engine — CLI Mode

Usage:
  bun run cli -- [options]

Central Search Engine & Monitor:
      --monitor list                      Show centrally monitored subreddits & index stats
      --monitor add <sub1> [sub2...]      Add subreddit(s) to central monitor & sync
      --monitor remove <sub1>             Remove subreddit from central monitor
      --monitor sync [sub1...]            Sync monitored subreddits into SQLite central index
      --search "<query>"                  Search central index (phrases, OR, -exclude, r/sub, domain:, min_score:, fuzzy)
      --suggest "<prefix>"                Fast typeahead suggestions from central index
      --min-score <n>                     Minimum score filter for --search
      --author <name>                     Author filter for --search
      --domain <host>                     Domain filter for --search

Live Feed Pulling:
  -s, --subreddit <name>   Subreddit to pull or filter (default: devvit)
      --sort <mode>        hot | new | top | rising | controversial | best (or relevance | score | comments for --search)
  -t, --timeframe <range>  hour | day | week | month | year | all
  -q, --query <text>       Live Reddit search query inside the subreddit
  -n, --limit <count>      Number of posts/comments to return (1-50, default: 10)
      --offset <n>         Offset for --search pagination
      --after <t3_id>      Cursor for live feed pagination
  -c, --comments <t3_id>   Fetch top comments for a post ID
      --json               Output raw JSON

Local API + UI Server:
      --serve              Start local HTTP API + UI server (http://localhost:8787)
  -p, --port <number>      Port for --serve (default: 8787)
  -h, --help               Show help`);
};

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const startLocalCliServer = async (
  defaultSubreddit: string,
  port: number,
  store: CentralFeedStore
): Promise<void> => {
  const bootMs = Date.now();
  const username = await getCliUsername();
  const distClientDir = path.resolve(
    import.meta.dirname,
    '..',
    '..',
    'dist',
    'client'
  );

  let pinnedSubreddits = store
    .getMonitorList()
    .subreddits.map((s) => s.name)
    .slice(0, 8);

  const app = new Hono();

  app.get('/api/health', (c) => {
    const monitor = store.getMonitorList();
    return c.json<HealthResponse>({
      type: 'health',
      status: 'ok',
      mode: 'cli-server',
      monitoredSubreddits: monitor.subreddits.length,
      indexedPosts: monitor.totalIndexedPosts,
      lastSyncedAt: monitor.lastUpdatedAt,
      uptimeSeconds: Math.floor((Date.now() - bootMs) / 1000),
    });
  });

  app.get('/api/init', (c) => {
    return c.json<InitResponse>({
      type: 'init',
      postId: 't3_cli_local',
      currentSubreddit: defaultSubreddit,
      username,
      config: {
        defaultSubreddit,
        defaultSort: 'hot',
        defaultLimit: 20,
      },
      pinnedSubreddits,
    });
  });

  app.get('/api/monitor', (c) => {
    return c.json<MonitorListResponse>(store.getMonitorList());
  });

  app.post('/api/monitor', async (c) => {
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

      const valid = candidates
        .map(normalizeSubredditName)
        .filter((item): item is string => item !== null);
      if (valid.length === 0) {
        return c.json<ApiErrorResponse>(
          { status: 'error', message: 'Provide valid subreddit name(s).' },
          400
        );
      }

      store.addMonitoredSubreddits(valid);
      if (shouldSync) {
        await store.syncMonitored(valid);
      }
      return c.json<MonitorListResponse>(store.getMonitorList());
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to add monitored subreddit';
      return c.json<ApiErrorResponse>({ status: 'error', message }, 400);
    }
  });

  app.delete('/api/monitor/:subreddit', (c) => {
    const raw = c.req.param('subreddit');
    if (!normalizeSubredditName(raw)) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid subreddit name.' },
        400
      );
    }
    const purge = c.req.query('purge') === '1';
    store.removeMonitoredSubreddit(raw, purge);
    return c.json<MonitorListResponse>(store.getMonitorList());
  });

  app.post('/api/monitor/sync', async (c) => {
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
      // Sync all enabled subreddits
    }

    const res = await store.syncMonitored(targetNames);
    return c.json<MonitorSyncResponse>(res);
  });

  app.get('/api/search', (c) => {
    const opts = parseSearchQueryParams((key) => c.req.query(key));
    const result = store.search(opts);
    return c.json<SearchResponse>(result);
  });

  app.get('/api/search/suggest', (c) => {
    const prefix = c.req.query('q') ?? c.req.query('prefix') ?? '';
    const limit = clampLimit(c.req.query('limit'), 8);
    const result = store.suggest(prefix, limit);
    return c.json<SuggestResponse>(result);
  });

  app.post('/api/webhooks/ingest/:platform', async (c) => {
    const platformParam = c.req.param('platform');
    let parsedBody: unknown;
    try {
      parsedBody = await c.req.json();
    } catch {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid JSON payload' },
        400
      );
    }
    const envelope = parseMinimalIngressEnvelope(
      platformParam,
      parsedBody,
      c.req.header('idempotency-key')
    );
    if (!envelope) {
      return c.json<ApiErrorResponse>(
        {
          status: 'error',
          message:
            'Invalid envelope: valid platform, sourceId, title, and url are required.',
        },
        400
      );
    }
    const result = store.ingestWebhookEnvelope(envelope);
    return c.json({
      type: 'webhook-ingest',
      action: result.action,
      canonicalId: result.canonicalId,
      minimalBytes: result.minimalBytes,
      slopVerdict: result.story.slopVerdict,
      aiGeneratedWarn: result.story.aiGeneratedWarn,
      verificationStatus: result.story.verificationStatus,
      sightingsCount: result.story.sightings.length,
      platformsSeen: result.story.platformsSeen,
      wayback: result.story.wayback,
    });
  });

  app.get('/api/dockyard/stories', (c) => {
    const includeSlop = c.req.query('includeSlop') === '1';
    const stories = store.getCanonicalStories(includeSlop);
    return c.json({
      type: 'dockyard-stories',
      totalStories: stories.length,
      stories,
    });
  });

  app.get('/api/dockyard/stories/:canonicalId/sightings', (c) => {
    const canonicalId = c.req.param('canonicalId');
    const story = store.getCanonicalStory(canonicalId);
    if (!story) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Canonical story not found' },
        404
      );
    }
    return c.json({
      type: 'story-sightings',
      canonicalId,
      platformsSeen: story.platformsSeen,
      sightings: story.sightings,
      wayback: story.wayback,
    });
  });

  app.get('/api/dockyard/wayback', (c) => {
    const rawUrl = c.req.query('url') ?? '';
    if (!rawUrl.trim()) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'url query param is required' },
        400
      );
    }
    const story = store.lookupWayback(rawUrl);
    if (!story) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'No archived snapshot found' },
        404
      );
    }
    return c.json({
      type: 'wayback-lookup',
      canonicalId: story.canonicalId,
      wayback: story.wayback,
      slopVerdict: story.slopVerdict,
    });
  });

  app.get('/api/feed', async (c) => {
    const rawSub = c.req.query('subreddit') ?? defaultSubreddit;
    const subreddit = normalizeSubredditName(rawSub);
    if (!subreddit) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid subreddit name.' },
        400
      );
    }

    const after = c.req.query('after')?.trim() || undefined;
    if (after && !isPostTid(after)) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid pagination cursor.' },
        400
      );
    }

    try {
      const query = (c.req.query('query') ?? '').trim();
      const rawTimeframe =
        c.req.query('timeframe') ?? (query.length > 0 ? 'all' : 'day');
      const feed = await pullCliFeed({
        subreddit,
        sort: parseFeedSort(c.req.query('sort')),
        timeframe: parseFeedTimeframe(rawTimeframe),
        query,
        after,
        limit: clampLimit(c.req.query('limit'), 20),
        refresh: c.req.query('refresh') === '1',
      });

      if (!feed.cached && feed.posts.length > 0) {
        store.upsertPosts(feed.posts);
      }

      return c.json<FeedResponse>(feed);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Feed fetch failed';
      return c.json<ApiErrorResponse>({ status: 'error', message }, 502);
    }
  });

  app.get('/api/posts/:postId/comments', async (c) => {
    const rawId = c.req.param('postId');
    const postId = rawId.startsWith('t3_') ? rawId : `t3_${rawId}`;
    if (!isPostTid(postId)) {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid Reddit post ID.' },
        400
      );
    }

    try {
      const comments = await pullCliComments(
        postId,
        clampLimit(c.req.query('limit'), 15)
      );
      return c.json<PostCommentsResponse>({
        type: 'comments',
        postId,
        comments,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to load comments';
      return c.json<ApiErrorResponse>({ status: 'error', message }, 502);
    }
  });

  app.post('/api/pinned/toggle', async (c) => {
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
          { status: 'error', message: 'Invalid subreddit name.' },
          400
        );
      }

      const lower = normalized.toLowerCase();
      const exists = pinnedSubreddits.some((s) => s.toLowerCase() === lower);
      pinnedSubreddits = exists
        ? pinnedSubreddits.filter((s) => s.toLowerCase() !== lower)
        : [normalized, ...pinnedSubreddits].slice(0, 12);

      return c.json<PinnedSubredditsResponse>({
        type: 'pinned',
        pinnedSubreddits,
      });
    } catch {
      return c.json<ApiErrorResponse>(
        { status: 'error', message: 'Invalid request body.' },
        400
      );
    }
  });

  app.get('*', async (c) => {
    const reqPath = c.req.path === '/' ? '/game.html' : c.req.path;
    const safeRelative = path
      .normalize(reqPath)
      .replace(/^(\.\.(\/|\\|$))+/, '');
    const filePath = path.join(distClientDir, safeRelative);
    if (!filePath.startsWith(distClientDir)) {
      return c.text('Forbidden', 403);
    }
    try {
      const content = await readFile(filePath);
      const ext = path.extname(filePath);
      const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
      return new Response(content, {
        status: 200,
        headers: { 'Content-Type': contentType },
      });
    } catch {
      return c.text('Not found', 404);
    }
  });

  serve({
    fetch: app.fetch,
    port,
  });

  console.log(
    `[CLI Server] u/${username} listening at http://localhost:${port}/ | centralIndex=${store.indexedCount} posts`
  );
};

const runMonitorCli = async (
  action: MonitorCommand,
  targets: readonly string[],
  jsonOutput: boolean,
  store: CentralFeedStore
): Promise<void> => {
  if (action === 'list') {
    const list = store.getMonitorList();
    if (jsonOutput) {
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    console.log(
      `\nCentral Monitor: ${list.subreddits.length} subreddits | ${list.totalIndexedPosts} indexed posts\n`
    );
    for (const sub of list.subreddits) {
      const members = sub.subscribersCount
        ? ` (${sub.subscribersCount.toLocaleString()} members)`
        : '';
      console.log(
        `- r/${sub.name}${members} | posts=${sub.postCount} | synced=${
          sub.lastSyncedAt ?? 'never'
        }${sub.lastError ? ` | err=${sub.lastError}` : ''}`
      );
    }
    return;
  }

  if (action === 'add') {
    const valid = targets
      .map(normalizeSubredditName)
      .filter((item): item is string => item !== null);
    if (valid.length === 0) {
      console.error('Provide at least one valid subreddit name to add.');
      process.exitCode = 1;
      return;
    }
    store.addMonitoredSubreddits(valid);
    const syncRes = await store.syncMonitored(valid);
    if (jsonOutput) {
      console.log(JSON.stringify(syncRes, null, 2));
      return;
    }
    console.log(
      `Added & synced ${valid.map((s) => `r/${s}`).join(', ')} in ${
        syncRes.tookMs
      }ms (total indexed: ${syncRes.totalIndexedPosts})`
    );
    return;
  }

  if (action === 'remove') {
    for (const target of targets) {
      store.removeMonitoredSubreddit(target, true);
    }
    const list = store.getMonitorList();
    if (jsonOutput) {
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    console.log(
      `Removed ${targets.join(', ')}. Remaining monitored: ${
        list.subreddits.length
      } (${list.totalIndexedPosts} indexed posts)`
    );
    return;
  }

  const syncRes = await store.syncMonitored(
    targets.length > 0 ? targets : undefined
  );
  if (jsonOutput) {
    console.log(JSON.stringify(syncRes, null, 2));
    return;
  }
  console.log(
    `\nSynced ${syncRes.results.length} monitored subreddits in ${syncRes.tookMs}ms | totalIndexed=${syncRes.totalIndexedPosts}\n`
  );
  for (const r of syncRes.results) {
    console.log(
      `- r/${r.subreddit}: fetched=${r.fetched}, uniqueUpserted=${r.upserted} (${r.durationMs}ms)${
        r.error ? ` [ERR: ${r.error}]` : ''
      }`
    );
  }
};

const main = async (): Promise<void> => {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const store = new CentralFeedStore();

  if (opts.serveMode) {
    const normalizedSub = normalizeSubredditName(opts.subreddit) ?? 'devvit';
    await startLocalCliServer(normalizedSub, opts.port, store);
    return;
  }

  if (opts.monitorAction) {
    await runMonitorCli(
      opts.monitorAction,
      opts.monitorTargets,
      opts.json,
      store
    );
    return;
  }

  if (opts.suggestPrefix !== undefined) {
    const res = store.suggest(opts.suggestPrefix, opts.limit);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(
      `\nSuggestions for "${opts.suggestPrefix}" (${res.tookMs}ms):\n`
    );
    for (const item of res.suggestions) {
      console.log(`- [${item.kind}] ${item.text}`);
    }
    return;
  }

  if (opts.searchQuery !== undefined) {
    if (store.indexedCount === 0) {
      await store.syncMonitored();
    }
    const subList =
      process.argv.includes('-s') || process.argv.includes('--subreddit')
        ? [opts.subreddit.replace(/^\/?r\//i, '')]
        : undefined;

    const searchRes = store.search({
      query: opts.searchQuery,
      subreddits: subList,
      author: opts.author,
      domain: opts.domain,
      minScore: opts.minScore,
      timeframe: opts.timeframe ? parseFeedTimeframe(opts.timeframe) : 'all',
      sort: parseSearchSort(opts.sort),
      offset: opts.offset,
      limit: opts.limit,
    });

    if (opts.json) {
      console.log(JSON.stringify(searchRes, null, 2));
      return;
    }

    console.log(
      `\n[Central Search] query="${searchRes.query}" | matches=${searchRes.totalMatches}/${searchRes.totalIndexedPosts} | took=${searchRes.tookMs}ms${
        searchRes.fuzzyApplied ? ' | fuzzy=true' : ''
      }\n`
    );
    for (const [idx, item] of searchRes.results.entries()) {
      console.log(
        `${idx + 1}. [${item.post.id}] score=${item.relevanceScore} | ▲ ${
          item.post.score
        } | 💬 ${item.post.numberOfComments} | r/${item.post.subredditName} | ${
          item.highlightedTitle
        }`
      );
      console.log(
        `   u/${item.post.authorName} • ${item.post.domain} • https://reddit.com${item.post.permalink}`
      );
    }
    if (searchRes.facets.subreddits.length > 0) {
      console.log(
        `\nFacets (subreddits): ${searchRes.facets.subreddits
          .map((b) => `r/${b.value}(${b.count})`)
          .join(', ')}`
      );
    }
    return;
  }

  const normalizedSub = normalizeSubredditName(opts.subreddit);
  if (!normalizedSub) {
    console.error(`Invalid subreddit name: "${opts.subreddit}"`);
    process.exitCode = 1;
    return;
  }

  const username = await getCliUsername();

  if (opts.commentsPostId) {
    const fullId = opts.commentsPostId.startsWith('t3_')
      ? opts.commentsPostId
      : `t3_${opts.commentsPostId}`;
    if (!isPostTid(fullId)) {
      console.error(`Invalid post ID: "${opts.commentsPostId}"`);
      process.exitCode = 1;
      return;
    }

    const comments = await pullCliComments(fullId, opts.limit);
    if (opts.json) {
      console.log(JSON.stringify({ postId: fullId, comments }, null, 2));
      return;
    }

    console.log(
      `\nAuthenticated as u/${username} — Top ${comments.length} comments on ${fullId}\n`
    );
    for (const [idx, comment] of comments.entries()) {
      const preview = comment.body.replace(/\s+/g, ' ').slice(0, 140);
      console.log(
        `${idx + 1}. [▲ ${comment.score}] u/${comment.authorName}: ${preview}${
          comment.body.length > 140 ? '…' : ''
        }`
      );
    }
    return;
  }

  if (opts.after && !isPostTid(opts.after)) {
    console.error(`Invalid pagination cursor: "${opts.after}"`);
    process.exitCode = 1;
    return;
  }

  const sort = parseFeedSort(opts.sort);
  const timeframe = parseFeedTimeframe(
    opts.timeframe ?? (opts.query.length > 0 ? 'all' : 'day')
  );
  const feed = await pullCliFeed({
    subreddit: normalizedSub,
    sort,
    timeframe,
    query: opts.query,
    after: opts.after,
    limit: opts.limit,
    refresh: true,
  });

  if (feed.posts.length > 0) {
    store.upsertPosts(feed.posts);
  }

  if (opts.json) {
    console.log(JSON.stringify(feed, null, 2));
    return;
  }

  const subStats = feed.subredditInfo?.subscribersCount
    ? ` (${feed.subredditInfo.subscribersCount.toLocaleString()} members)`
    : '';
  console.log(
    `\n[u/${username}] r/${feed.subreddit}${subStats} | sort=${feed.sort}${
      feed.query ? ` | query="${feed.query}"` : ''
    } | pulled=${feed.posts.length}\n`
  );

  for (const [idx, post] of feed.posts.entries()) {
    console.log(
      `${idx + 1}. [${post.id}] ▲ ${post.score} | 💬 ${post.numberOfComments} | ${post.title}`
    );
    console.log(
      `   u/${post.authorName} • ${post.domain} • https://reddit.com${post.permalink}`
    );
  }

  if (feed.nextCursor) {
    console.log(`\nNext page cursor: --after ${feed.nextCursor}`);
  }
};

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
