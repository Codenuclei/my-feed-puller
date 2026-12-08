# Reddit API Feed Puller & Central Search Engine

A full-featured Reddit API feed puller, central subreddit monitor, and BM25 search engine built with **Devvit Web** (**React 19**, **Tailwind CSS 4**, **Hono**, **`@devvit/web/server`**) plus a **Bun + SQLite CLI & HTTP API Server**.

## Features

- **Central Monitored Subreddits Store**:
  - **Devvit Server (`src/server/core/monitor.ts`)**: Centrally stores monitored subreddits and indexed posts in Devvit **Redis**, refreshed automatically every 15 minutes via `scheduler.tasks.syncMonitored` (`/internal/cron/sync-monitored`) or on demand via `POST /api/monitor/sync`.
  - **CLI / Standalone Server (`src/cli/centralStore.ts`)**: Persists monitored subreddits and indexed posts in **SQLite (`bun:sqlite` WAL)** and hydrates an in-memory BM25 inverted index for sub-5ms queries.
- **Full-Featured Search Engine (`src/shared/searchEngine.ts`)**:
  - BM25 ranking with field boosts (`title`, `flairText`, `subredditName`, `authorName`, `domain`, `body`).
  - Query syntax: `"exact phrases"`, `AND` / `OR`, `-exclusions` / `NOT term`, prefix wildcards (`type*`), `subreddit:name` (`r/name`), `author:name` (`u/name`), `domain:host`, `flair:tag`, `min_score:N`, `min_comments:N`, `is:self`, `is:link`, `is:nsfw`, `is:stickied`.
  - Damerau-Levenshtein fuzzy typo fallback, highlighted snippets, faceted counts (`subreddits`, `domains`, `flairs`, `authors`, `kinds`), and prefix autocomplete (`GET /api/search/suggest`).
- **Live Reddit API Feed Puller**:
  - Pull `hot`, `new`, `top`, `rising`, `controversial`, `best`, and live `search` listings with cursor pagination (`after=t3_...`) and post comments (`GET /api/posts/:postId/comments`).

## HTTP API Endpoints

- `GET /api/health` — Server mode, monitored subreddit count, indexed post count, last sync timestamp
- `GET /api/monitor` — List monitored subreddits and index statistics
- `POST /api/monitor` — Add subreddit(s) to the central monitor (`{ "subreddit": "MachineLearning", "sync": true }`)
- `DELETE /api/monitor/:subreddit?purge=1` — Stop monitoring a subreddit
- `POST /api/monitor/sync` — Sync all (or selected) monitored subreddits into the central store
- `GET /api/search?q=...&sort=relevance|score|new|comments|hot&subreddit=...&domain=...&minScore=...&timeframe=...&kind=...` — Sub-5ms BM25 search over the central index
- `GET /api/search/suggest?q=...&limit=8` — Typeahead suggestions
- `GET /api/feed?subreddit=...&sort=hot|new|top|rising|controversial|best&limit=20&after=...` — Live Reddit feed puller
- `GET /api/posts/:postId/comments?limit=15` — Post comments

## Commands (Bun)

```bash
bun install
bun run type-check
bun run lint
bun run test:unit
bun run build
```

## CLI & Standalone API Mode

```bash
# Sync centrally monitored subreddits into SQLite
bun run cli -- --monitor sync

# Add a subreddit to the central monitor & sync immediately
bun run cli -- --monitor add LocalLLaMA

# Fast central index search (phrases, booleans, filters, facets)
bun run cli -- --search '"AI learned from us"'
bun run cli -- --search "ai -crypto min_score:100" --sort score -n 10
bun run cli -- --suggest "type"

# Start the local HTTP API + UI server at http://localhost:8787
bun run cli -- --serve --port 8787
```

## Running on Reddit (Devvit)

```bash
bun run login
bun run deploy
bun run dev
```
