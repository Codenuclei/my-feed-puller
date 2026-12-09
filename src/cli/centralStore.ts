import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import type {
  FeedPostItem,
  MonitorListResponse,
  MonitorSyncResponse,
  MonitorSyncResult,
  MonitoredSubreddit,
  SearchResponse,
  SuggestResponse,
} from '../shared/api';
import type { SearchQueryOptions } from '../shared/searchEngine';
import { FeedSearchEngine } from '../shared/searchEngine';
import type {
  CanonicalStoryRecord,
  IngestResult,
  MinimalIngressEnvelope,
} from '../shared/dockyard';
import { DockyardCanonicalRegistry } from '../shared/dockyard';
import { normalizeSubredditName, pullCliFeed } from './redditCliClient';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'central-feed.sqlite');

const DEFAULT_MONITORED_SUBREDDITS = [
  'devvit',
  'technology',
  'programming',
  'ChatGPT',
  'artificial',
  'announcements',
];

type MonitoredRow = {
  name: string;
  enabled: number;
  added_at: string;
  last_synced_at: string | null;
  post_count: number;
  subscribers_count: number | null;
  last_error: string | null;
};

type PostPayloadRow = {
  payload_json: string;
  updated_at: string;
};

const isFeedPostItem = (value: unknown): value is FeedPostItem =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'title' in value &&
  typeof value.title === 'string';

const isCanonicalStoryRecord = (value: unknown): value is CanonicalStoryRecord =>
  typeof value === 'object' &&
  value !== null &&
  'canonicalId' in value &&
  typeof value.canonicalId === 'string';

export class CentralFeedStore {
  private db: Database;
  private engine = new FeedSearchEngine();
  private dockyard = new DockyardCanonicalRegistry();
  private lastUpdatedAt: string | null = null;

  constructor(dbPath = DB_PATH) {
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.initSchema();
    this.seedDefaultsIfEmpty();
    this.hydrateEngine();
  }

  private initSchema(): void {
    this.db.run('PRAGMA journal_mode = WAL;');
    this.db.run(`
      CREATE TABLE IF NOT EXISTS monitored_subreddits (
        name TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 1,
        added_at TEXT NOT NULL,
        last_synced_at TEXT,
        post_count INTEGER NOT NULL DEFAULT 0,
        subscribers_count INTEGER,
        last_error TEXT
      );
    `);
    this.db.run(`
      CREATE TABLE IF NOT EXISTS indexed_posts (
        id TEXT PRIMARY KEY,
        subreddit_name TEXT NOT NULL,
        title TEXT NOT NULL,
        author_name TEXT NOT NULL,
        domain TEXT NOT NULL,
        score INTEGER NOT NULL,
        number_of_comments INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_posts_sub ON indexed_posts(subreddit_name);'
    );
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_posts_created ON indexed_posts(created_at DESC);'
    );
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_posts_score ON indexed_posts(score DESC);'
    );
    this.db.run(`
      CREATE TABLE IF NOT EXISTS canonical_stories (
        canonical_id TEXT PRIMARY KEY,
        canonical_url TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        slop_verdict TEXT NOT NULL,
        sightings_count INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_stories_url ON canonical_stories(canonical_url);'
    );
    this.db.run(`
      CREATE TABLE IF NOT EXISTS webhook_idempotency (
        idem_key TEXT PRIMARY KEY,
        canonical_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  private seedDefaultsIfEmpty(): void {
    const row = this.db
      .query<{ count: number }>('SELECT COUNT(*) AS count FROM monitored_subreddits')
      .get();
    if (row && row.count > 0) return;

    const now = new Date().toISOString();
    const insert = this.db.query(
      'INSERT OR IGNORE INTO monitored_subreddits (name, enabled, added_at, post_count) VALUES (?, 1, ?, 0)'
    );
    for (const name of DEFAULT_MONITORED_SUBREDDITS) {
      insert.run(name, now);
    }
  }

  private hydrateEngine(): void {
    const rows = this.db
      .query<PostPayloadRow>(
        'SELECT payload_json, updated_at FROM indexed_posts ORDER BY created_at DESC'
      )
      .all();

    this.engine.clear();
    const posts: FeedPostItem[] = [];
    for (const row of rows) {
      try {
        const parsed: unknown = JSON.parse(row.payload_json);
        if (isFeedPostItem(parsed)) {
          posts.push(parsed);
          if (!this.lastUpdatedAt || row.updated_at > this.lastUpdatedAt) {
            this.lastUpdatedAt = row.updated_at;
          }
        }
      } catch {
        // Ignore malformed row
      }
    }
    this.engine.upsertMany(posts);

    const storyRows = this.db
      .query<{ payload_json: string }>(
        'SELECT payload_json FROM canonical_stories ORDER BY updated_at DESC'
      )
      .all();
    const stories: CanonicalStoryRecord[] = [];
    for (const row of storyRows) {
      try {
        const parsed: unknown = JSON.parse(row.payload_json);
        if (isCanonicalStoryRecord(parsed)) stories.push(parsed);
      } catch {
        // Ignore malformed row
      }
    }
    const idemRows = this.db
      .query<{ idem_key: string; canonical_id: string }>(
        'SELECT idem_key, canonical_id FROM webhook_idempotency'
      )
      .all();
    this.dockyard.hydrate(
      stories,
      idemRows.map((r) => [r.idem_key, r.canonical_id])
    );
  }

  get indexedCount(): number {
    return this.engine.size;
  }

  get lastSyncTimestamp(): string | null {
    return this.lastUpdatedAt;
  }

  getMonitorList(): MonitorListResponse {
    const rows = this.db
      .query<MonitoredRow>(
        'SELECT name, enabled, added_at, last_synced_at, post_count, subscribers_count, last_error FROM monitored_subreddits ORDER BY added_at ASC'
      )
      .all();

    const countRows = this.db
      .query<{ sub: string; cnt: number }>(
        'SELECT LOWER(subreddit_name) AS sub, COUNT(*) AS cnt FROM indexed_posts GROUP BY LOWER(subreddit_name)'
      )
      .all();
    const counts = new Map(countRows.map((r) => [r.sub, r.cnt]));

    const subreddits: MonitoredSubreddit[] = rows.map((row) => ({
      name: row.name,
      enabled: row.enabled === 1,
      addedAt: row.added_at,
      lastSyncedAt: row.last_synced_at,
      postCount: counts.get(row.name.toLowerCase()) ?? row.post_count,
      subscribersCount: row.subscribers_count ?? undefined,
      lastError: row.last_error ?? undefined,
    }));

    return {
      type: 'monitor-list',
      subreddits,
      totalIndexedPosts: this.engine.size,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  addMonitoredSubreddits(rawNames: readonly string[]): MonitoredSubreddit[] {
    const now = new Date().toISOString();
    const upsertStmt = this.db.query(`
      INSERT INTO monitored_subreddits (name, enabled, added_at, post_count)
      VALUES (?, 1, ?, 0)
      ON CONFLICT(name) DO UPDATE SET enabled = 1
    `);

    const existingRows = this.db
      .query<{ name: string }>('SELECT name FROM monitored_subreddits')
      .all();
    const existingLower = new Map(
      existingRows.map((r) => [r.name.toLowerCase(), r.name])
    );

    const tx = this.db.transaction((names: readonly string[]) => {
      for (const raw of names) {
        const normalized = normalizeSubredditName(raw);
        if (!normalized) continue;
        const canonical =
          existingLower.get(normalized.toLowerCase()) ?? normalized;
        upsertStmt.run(canonical, now);
      }
    });

    tx(rawNames);
    return this.getMonitorList().subreddits;
  }

  removeMonitoredSubreddit(
    rawName: string,
    purgePosts = false
  ): MonitoredSubreddit[] {
    const normalized = normalizeSubredditName(rawName);
    if (!normalized) return this.getMonitorList().subreddits;

    this.db
      .query('DELETE FROM monitored_subreddits WHERE LOWER(name) = LOWER(?)')
      .run(normalized);

    if (purgePosts) {
      this.db
        .query('DELETE FROM indexed_posts WHERE LOWER(subreddit_name) = LOWER(?)')
        .run(normalized);
      this.engine.removeBySubreddit(normalized);
    }

    return this.getMonitorList().subreddits;
  }

  upsertPosts(posts: readonly FeedPostItem[]): number {
    if (posts.length === 0) return 0;
    const now = new Date().toISOString();
    const stmt = this.db.query(`
      INSERT INTO indexed_posts (
        id, subreddit_name, title, author_name, domain,
        score, number_of_comments, created_at, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        score = excluded.score,
        number_of_comments = excluded.number_of_comments,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `);

    const tx = this.db.transaction((batch: readonly FeedPostItem[]) => {
      for (const post of batch) {
        stmt.run(
          post.id,
          post.subredditName,
          post.title,
          post.authorName,
          post.domain,
          post.score,
          post.numberOfComments,
          post.createdAt,
          JSON.stringify(post),
          now
        );
      }
    });

    tx(posts);
    this.engine.upsertMany(posts);
    this.lastUpdatedAt = now;
    return posts.length;
  }

  async syncMonitored(
    targetNames?: readonly string[],
    limitPerSort = 25
  ): Promise<MonitorSyncResponse> {
    const startMs = performance.now();
    const current = this.getMonitorList().subreddits;
    const targets =
      targetNames && targetNames.length > 0
        ? current.filter((item) =>
            targetNames.some(
              (name) => name.toLowerCase() === item.name.toLowerCase()
            )
          )
        : current.filter((item) => item.enabled);

    const results: MonitorSyncResult[] = [];
    const updateMeta = this.db.query(`
      UPDATE monitored_subreddits
      SET last_synced_at = ?, post_count = ?, subscribers_count = COALESCE(?, subscribers_count), last_error = ?
      WHERE LOWER(name) = LOWER(?)
    `);

    const syncOne = async (subredditName: string): Promise<MonitorSyncResult> => {
      const t0 = performance.now();
      try {
        const [hotRes, newRes] = await Promise.all([
          pullCliFeed({
            subreddit: subredditName,
            sort: 'hot',
            timeframe: 'day',
            query: '',
            limit: limitPerSort,
            refresh: true,
          }),
          pullCliFeed({
            subreddit: subredditName,
            sort: 'new',
            timeframe: 'day',
            query: '',
            limit: Math.min(15, limitPerSort),
            refresh: true,
          }),
        ]);

        const dedup = new Map<string, FeedPostItem>();
        for (const post of [...hotRes.posts, ...newRes.posts]) {
          dedup.set(post.id, post);
        }

        const uniquePosts = Array.from(dedup.values());
        this.upsertPosts(uniquePosts);

        const countRow = this.db
          .query<{ cnt: number }>(
            'SELECT COUNT(*) AS cnt FROM indexed_posts WHERE LOWER(subreddit_name) = LOWER(?)'
          )
          .get(subredditName);

        const now = new Date().toISOString();
        updateMeta.run(
          now,
          countRow?.cnt ?? uniquePosts.length,
          hotRes.subredditInfo?.subscribersCount ?? null,
          null,
          subredditName
        );

        return {
          subreddit: subredditName,
          fetched: hotRes.posts.length + newRes.posts.length,
          upserted: uniquePosts.length,
          durationMs: Number((performance.now() - t0).toFixed(1)),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Sync failed';
        updateMeta.run(new Date().toISOString(), 0, null, message, subredditName);
        return {
          subreddit: subredditName,
          fetched: 0,
          upserted: 0,
          durationMs: Number((performance.now() - t0).toFixed(1)),
          error: message,
        };
      }
    };

    const CONCURRENCY = 3;
    for (let i = 0; i < targets.length; i += CONCURRENCY) {
      const batch = targets.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map((item) => syncOne(item.name))
      );
      results.push(...batchResults);
    }

    return {
      type: 'monitor-sync',
      results,
      totalIndexedPosts: this.engine.size,
      tookMs: Number((performance.now() - startMs).toFixed(1)),
    };
  }

  search(opts: SearchQueryOptions): SearchResponse {
    return this.engine.search(opts);
  }

  suggest(prefix: string, limit = 8): SuggestResponse {
    return this.engine.suggest(prefix, limit);
  }

  ingestWebhookEnvelope(envelope: MinimalIngressEnvelope): IngestResult {
    const result = this.dockyard.ingestEnvelope(envelope);
    if (result.action === 'deduplicated_idempotency') {
      return result;
    }

    const now = new Date().toISOString();
    const idemKey =
      envelope.idempotencyKey ?? `${envelope.platform}:${envelope.sourceId}`;

    this.db
      .query(
        'INSERT OR IGNORE INTO webhook_idempotency (idem_key, canonical_id, created_at) VALUES (?, ?, ?)'
      )
      .run(idemKey, result.canonicalId, now);

    this.db
      .query(
        `
      INSERT INTO canonical_stories (
        canonical_id, canonical_url, content_hash, slop_verdict,
        sightings_count, payload_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_id) DO UPDATE SET
        sightings_count = excluded.sightings_count,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `
      )
      .run(
        result.canonicalId,
        result.story.canonicalUrl,
        result.story.contentHash,
        result.story.slopVerdict,
        result.story.sightings.length,
        JSON.stringify(result.story),
        now
      );

    if (result.story.slopVerdict !== 'YES') {
      this.upsertPosts([result.story.primaryPost]);
    }
    return result;
  }

  getCanonicalStories(includeSlop = false): CanonicalStoryRecord[] {
    return this.dockyard
      .getAllStories()
      .filter((s) => includeSlop || s.slopVerdict !== 'YES');
  }

  getCanonicalStory(canonicalId: string): CanonicalStoryRecord | undefined {
    return this.dockyard.getStory(canonicalId);
  }

  lookupWayback(url: string): CanonicalStoryRecord | undefined {
    return this.dockyard.lookupWayback(url);
  }
}
