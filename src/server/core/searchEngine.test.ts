import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FeedPostItem } from '../../shared/api';
import { FeedSearchEngine, parseSearchQuery } from '../../shared/searchEngine';

const makePost = (overrides: Partial<FeedPostItem>): FeedPostItem => ({
  id: 't3_1',
  title: 'Default Post Title',
  authorName: 'alice',
  subredditName: 'technology',
  permalink: '/r/technology/comments/1/default/',
  url: 'https://example.com/article',
  domain: 'example.com',
  score: 100,
  numberOfComments: 20,
  createdAt: new Date().toISOString(),
  stickied: false,
  nsfw: false,
  spoiler: false,
  locked: false,
  isSelf: false,
  ...overrides,
});

void describe('FeedSearchEngine', async () => {
  const samplePosts: FeedPostItem[] = [
    makePost({
      id: 't3_ai_1',
      title: 'AI learned from us, and it shows.',
      authorName: 'Relative_Fly9942',
      subredditName: 'ChatGPT',
      domain: 'i.redd.it',
      score: 1835,
      numberOfComments: 114,
      flairText: 'Funny',
    }),
    makePost({
      id: 't3_ai_2',
      title: 'Nvidia AI chips export probe widens in China',
      authorName: 'esporx',
      subredditName: 'technology',
      domain: 'aol.com',
      score: 29629,
      numberOfComments: 1012,
      flairText: 'Hardware',
    }),
    makePost({
      id: 't3_ts_1',
      title: 'Announcing TypeScript 7.1 RC with native compiler speedups',
      authorName: 'DanielRosenwasser',
      subredditName: 'programming',
      domain: 'devblogs.microsoft.com',
      score: 420,
      numberOfComments: 55,
      body: 'TypeScript 7.1 improves incremental builds and language service responsiveness.',
      isSelf: true,
    }),
    makePost({
      id: 't3_dev_1',
      title: 'Devvit Web Redis caching patterns for feed apps',
      authorName: 'devvit_builder',
      subredditName: 'devvit',
      domain: 'self.devvit',
      score: 45,
      numberOfComments: 8,
      body: 'Use Hono and Redis TTL keys to keep custom posts fast.',
      isSelf: true,
      stickied: true,
    }),
  ];

  await it('parses phrases, booleans, negations, and field operators', () => {
    const parsed = parseSearchQuery(
      '"ai learned" OR typescript -probe subreddit:technology min_score:50 is:link'
    );
    assert.deepEqual(parsed.phrases, ['ai learned']);
    assert.equal(parsed.clauses.length, 2);
    assert.deepEqual(parsed.excludedTerms, ['probe']);
    assert.deepEqual(parsed.subreddits, ['technology']);
    assert.equal(parsed.minScore, 50);
    assert.equal(parsed.kind, 'link');
  });

  await it('ranks exact phrase matches and highlights matched terms', () => {
    const engine = new FeedSearchEngine();
    engine.upsertMany(samplePosts);

    const res = engine.search({ query: '"AI learned from us"' });
    assert.equal(res.totalMatches, 1);
    assert.equal(res.results[0]?.post.id, 't3_ai_1');
    assert.equal(res.fuzzyApplied, false);
    assert.ok(res.results[0]?.highlightedTitle.includes('[[AI]]'));
  });

  await it('supports negation, boolean OR, and faceted filtering', () => {
    const engine = new FeedSearchEngine();
    engine.upsertMany(samplePosts);

    const excluded = engine.search({ query: 'ai -nvidia' });
    assert.equal(excluded.totalMatches, 1);
    assert.equal(excluded.results[0]?.post.id, 't3_ai_1');

    const orResult = engine.search({ query: 'typescript OR devvit' });
    assert.equal(orResult.totalMatches, 2);
    assert.equal(orResult.facets.subreddits.length, 2);
  });

  await it('handles typo-tolerant fuzzy search and autocomplete suggestions', () => {
    const engine = new FeedSearchEngine();
    engine.upsertMany(samplePosts);

    const fuzzy = engine.search({ query: 'typscript' });
    assert.equal(fuzzy.fuzzyApplied, true);
    assert.equal(fuzzy.results[0]?.post.id, 't3_ts_1');

    const suggest = engine.suggest('type', 5);
    assert.ok(suggest.suggestions.some((s) => s.text === 'typescript'));
  });
});
