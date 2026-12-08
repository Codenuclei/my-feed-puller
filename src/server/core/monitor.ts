import { reddit, redis } from '@devvit/web/server';
import type {
  FeedPostItem,
  MonitorListResponse,
  MonitorSyncResponse,
  MonitorSyncResult,
  MonitoredSubreddit,
  SearchResponse,
  SuggestResponse,
} from '../../shared/api';
import type { SearchQueryOptions } from '../../shared/searchEngine';
import { FeedSearchEngine } from '../../shared/searchEngine';
import { normalizeSubredditName, serializePost } from './feed';

const MONITOR_KEY = 'central:monitored:v1';
const CENTRAL_POSTS_KEY = 'central:posts:v1';
const MAX_INDEXED_POSTS = 600;
const MAX_MONITORED_SUBREDDITS = 25;

const DEFAULT_MONITORED_SUBREDDITS = [
  'announcements',
  'devvit',
  'technology',
  'programming',
  'ChatGPT',
  'artificial',
];

type StoredIndexPayload = {
  updatedAt: string;
  posts: FeedPostItem[];
};

let cachedUpdatedAt = '';
const cachedEngine = new FeedSearchEngine();

const isMonitoredArray = (value: unknown): value is MonitoredSubreddit[] =>
  Array.isArray(value) &&
  value.every(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      'name' in item &&
      typeof item.name === 'string'
  );

const isStoredIndexPayload = (value: unknown): value is StoredIndexPayload =>
  typeof value === 'object' &&
  value !== null &&
  'updatedAt' in value &&
  typeof value.updatedAt === 'string' &&
  'posts' in value &&
  Array.isArray(value.posts);

const loadMonitoredList = async (
  scopeSubreddit: string
): Promise<MonitoredSubreddit[]> => {
  try {
    const raw = await redis.get(MONITOR_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isMonitoredArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {
    // Fall through to seed defaults
  }

  const now = new Date().toISOString();
  const seen = new Set<string>();
  const seeded: MonitoredSubreddit[] = [];
  for (const candidate of [scopeSubreddit, ...DEFAULT_MONITORED_SUBREDDITS]) {
    const normalized = normalizeSubredditName(candidate);
    if (normalized && !seen.has(normalized.toLowerCase())) {
      seen.add(normalized.toLowerCase());
      seeded.push({
        name: normalized,
        enabled: true,
        addedAt: now,
        lastSyncedAt: null,
        postCount: 0,
      });
    }
  }

  try {
    await redis.set(MONITOR_KEY, JSON.stringify(seeded));
  } catch {
    // Non-fatal
  }

  return seeded;
};

const saveMonitoredList = async (
  list: MonitoredSubreddit[]
): Promise<void> => {
  await redis.set(MONITOR_KEY, JSON.stringify(list));
};

const loadCentralIndex = async (): Promise<StoredIndexPayload> => {
  try {
    const raw = await redis.get(CENTRAL_POSTS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isStoredIndexPayload(parsed)) {
        if (parsed.updatedAt !== cachedUpdatedAt) {
          cachedEngine.clear();
          cachedEngine.upsertMany(parsed.posts);
          cachedUpdatedAt = parsed.updatedAt;
        }
        return parsed;
      }
    }
  } catch {
    // Ignore corrupt cache and start empty
  }

  return {
    updatedAt: cachedUpdatedAt || new Date(0).toISOString(),
    posts: [],
  };
};

const saveCentralIndex = async (
  posts: FeedPostItem[]
): Promise<StoredIndexPayload> => {
  const deduped = new Map<string, FeedPostItem>();
  for (const post of posts) {
    const existing = deduped.get(post.id);
    if (!existing || post.score >= existing.score) {
      deduped.set(post.id, post);
    }
  }

  const trimmed = Array.from(deduped.values())
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, MAX_INDEXED_POSTS);

  const payload: StoredIndexPayload = {
    updatedAt: new Date().toISOString(),
    posts: trimmed,
  };

  cachedEngine.clear();
  cachedEngine.upsertMany(trimmed);
  cachedUpdatedAt = payload.updatedAt;

  await redis.set(CENTRAL_POSTS_KEY, JSON.stringify(payload));
  return payload;
};

export const indexPostsIntoCentralStore = async (
  incoming: readonly FeedPostItem[]
): Promise<number> => {
  if (incoming.length === 0) return cachedEngine.size;
  const current = await loadCentralIndex();
  const merged = await saveCentralIndex([...incoming, ...current.posts]);
  return merged.posts.length;
};

export const getMonitorList = async (
  scopeSubreddit: string
): Promise<MonitorListResponse> => {
  const [subreddits, indexPayload] = await Promise.all([
    loadMonitoredList(scopeSubreddit),
    loadCentralIndex(),
  ]);

  const countsBySub = new Map<string, number>();
  for (const post of indexPayload.posts) {
    const key = post.subredditName.toLowerCase();
    countsBySub.set(key, (countsBySub.get(key) ?? 0) + 1);
  }

  const enriched = subreddits.map((sub) => ({
    ...sub,
    postCount: countsBySub.get(sub.name.toLowerCase()) ?? sub.postCount,
  }));

  return {
    type: 'monitor-list',
    subreddits: enriched,
    totalIndexedPosts: indexPayload.posts.length,
    lastUpdatedAt:
      indexPayload.posts.length > 0 ? indexPayload.updatedAt : null,
  };
};

export const addMonitoredSubreddits = async (
  scopeSubreddit: string,
  rawNames: string[]
): Promise<MonitoredSubreddit[]> => {
  const current = await loadMonitoredList(scopeSubreddit);
  const existingMap = new Map(
    current.map((item) => [item.name.toLowerCase(), item])
  );
  const now = new Date().toISOString();

  for (const raw of rawNames) {
    const normalized = normalizeSubredditName(raw);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (!existingMap.has(key) && existingMap.size < MAX_MONITORED_SUBREDDITS) {
      existingMap.set(key, {
        name: normalized,
        enabled: true,
        addedAt: now,
        lastSyncedAt: null,
        postCount: 0,
      });
    }
  }

  const nextList = Array.from(existingMap.values());
  await saveMonitoredList(nextList);
  return nextList;
};

export const removeMonitoredSubreddit = async (
  scopeSubreddit: string,
  rawName: string,
  purgePosts = false
): Promise<MonitoredSubreddit[]> => {
  const normalized = normalizeSubredditName(rawName);
  const current = await loadMonitoredList(scopeSubreddit);
  if (!normalized) return current;

  const targetLower = normalized.toLowerCase();
  const nextList = current.filter(
    (item) => item.name.toLowerCase() !== targetLower
  );
  await saveMonitoredList(nextList);

  if (purgePosts) {
    const indexPayload = await loadCentralIndex();
    const filtered = indexPayload.posts.filter(
      (post) => post.subredditName.toLowerCase() !== targetLower
    );
    await saveCentralIndex(filtered);
  }

  return nextList;
};

const syncSingleSubreddit = async (
  subredditName: string,
  limitPerSort = 20
): Promise<{
  posts: FeedPostItem[];
  subscribersCount?: number | undefined;
  result: MonitorSyncResult;
}> => {
  const t0 = performance.now();
  try {
    const [hotPosts, newPosts, info] = await Promise.all([
      reddit
        .getHotPosts({
          subredditName,
          limit: limitPerSort,
          pageSize: limitPerSort,
        })
        .get(limitPerSort),
      reddit
        .getNewPosts({
          subredditName,
          limit: Math.min(15, limitPerSort),
          pageSize: Math.min(15, limitPerSort),
        })
        .get(Math.min(15, limitPerSort)),
      reddit.getSubredditInfoByName(subredditName).catch(() => undefined),
    ]);

    const dedup = new Map<string, FeedPostItem>();
    for (const post of [...hotPosts, ...newPosts]) {
      dedup.set(post.id, serializePost(post));
    }

    const serialized = Array.from(dedup.values());
    return {
      posts: serialized,
      subscribersCount: info?.subscribersCount,
      result: {
        subreddit: subredditName,
        fetched: hotPosts.length + newPosts.length,
        upserted: serialized.length,
        durationMs: Number((performance.now() - t0).toFixed(1)),
      },
    };
  } catch (err) {
    return {
      posts: [],
      result: {
        subreddit: subredditName,
        fetched: 0,
        upserted: 0,
        durationMs: Number((performance.now() - t0).toFixed(1)),
        error: err instanceof Error ? err.message : 'Sync failed',
      },
    };
  }
};

export const syncMonitoredSubreddits = async (
  scopeSubreddit: string,
  targetNames?: string[]
): Promise<MonitorSyncResponse> => {
  const startMs = performance.now();
  const monitored = await loadMonitoredList(scopeSubreddit);
  const existingIndex = await loadCentralIndex();

  const targets =
    targetNames && targetNames.length > 0
      ? monitored.filter((item) =>
          targetNames.some(
            (name) => name.toLowerCase() === item.name.toLowerCase()
          )
        )
      : monitored.filter((item) => item.enabled);

  const collectedPosts: FeedPostItem[] = [...existingIndex.posts];
  const results: MonitorSyncResult[] = [];
  const metaBySub = new Map<
    string,
    { syncedAt: string; subscribersCount?: number | undefined; error?: string | undefined }
  >();

  const BATCH_SIZE = 3;
  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const batch = targets.slice(i, i + BATCH_SIZE);
    const settled = await Promise.all(
      batch.map((item) => syncSingleSubreddit(item.name, 20))
    );
    const now = new Date().toISOString();
    for (const entry of settled) {
      collectedPosts.push(...entry.posts);
      results.push(entry.result);
      metaBySub.set(entry.result.subreddit.toLowerCase(), {
        syncedAt: now,
        subscribersCount: entry.subscribersCount,
        error: entry.result.error,
      });
    }
  }

  const savedIndex = await saveCentralIndex(collectedPosts);

  const countsBySub = new Map<string, number>();
  for (const post of savedIndex.posts) {
    const key = post.subredditName.toLowerCase();
    countsBySub.set(key, (countsBySub.get(key) ?? 0) + 1);
  }

  const updatedList = monitored.map((item) => {
    const meta = metaBySub.get(item.name.toLowerCase());
    return {
      ...item,
      postCount: countsBySub.get(item.name.toLowerCase()) ?? item.postCount,
      lastSyncedAt: meta ? meta.syncedAt : item.lastSyncedAt,
      subscribersCount: meta?.subscribersCount ?? item.subscribersCount,
      lastError: meta ? meta.error : item.lastError,
    };
  });

  await saveMonitoredList(updatedList);

  return {
    type: 'monitor-sync',
    results,
    totalIndexedPosts: savedIndex.posts.length,
    tookMs: Number((performance.now() - startMs).toFixed(1)),
  };
};

export const searchCentralIndex = async (
  opts: SearchQueryOptions,
  scopeSubreddit: string
): Promise<SearchResponse> => {
  const indexPayload = await loadCentralIndex();
  if (indexPayload.posts.length === 0) {
    await syncMonitoredSubreddits(scopeSubreddit);
  }
  return cachedEngine.search(opts);
};

export const suggestCentralIndex = async (
  prefix: string,
  limit: number,
  scopeSubreddit: string
): Promise<SuggestResponse> => {
  const indexPayload = await loadCentralIndex();
  if (indexPayload.posts.length === 0) {
    await syncMonitoredSubreddits(scopeSubreddit);
  }
  return cachedEngine.suggest(prefix, limit);
};
