import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampLimit,
  isPostTid,
  normalizeSubredditName,
  parseFeedSort,
  parseFeedTimeframe,
} from './feed';

void describe('feed parameter helpers', async () => {
  await it('normalizes valid subreddit names and strips r/ prefix', () => {
    assert.equal(normalizeSubredditName('r/technology'), 'technology');
    assert.equal(normalizeSubredditName('/r/Devvit/'), 'Devvit');
    assert.equal(normalizeSubredditName('  programming  '), 'programming');
    assert.equal(normalizeSubredditName('all'), 'all');
  });

  await it('rejects invalid subreddit names', () => {
    assert.equal(normalizeSubredditName(''), null);
    assert.equal(normalizeSubredditName('a'), null);
    assert.equal(normalizeSubredditName('invalid name'), null);
    assert.equal(normalizeSubredditName('too/many/slashes'), null);
    assert.equal(normalizeSubredditName('x'.repeat(22)), null);
  });

  await it('parses feed sort modes with safe fallback', () => {
    assert.equal(parseFeedSort('hot'), 'hot');
    assert.equal(parseFeedSort('NEW'), 'new');
    assert.equal(parseFeedSort('top'), 'top');
    assert.equal(parseFeedSort('rising'), 'rising');
    assert.equal(parseFeedSort('controversial'), 'controversial');
    assert.equal(parseFeedSort('best'), 'best');
    assert.equal(parseFeedSort('unknown'), 'hot');
    assert.equal(parseFeedSort(undefined), 'hot');
  });

  await it('parses timeframes with safe fallback', () => {
    assert.equal(parseFeedTimeframe('hour'), 'hour');
    assert.equal(parseFeedTimeframe('WEEK'), 'week');
    assert.equal(parseFeedTimeframe('all'), 'all');
    assert.equal(parseFeedTimeframe('decade'), 'day');
  });

  await it('clamps fetch limits between 5 and 50', () => {
    assert.equal(clampLimit(1), 5);
    assert.equal(clampLimit('15'), 15);
    assert.equal(clampLimit(200), 50);
    assert.equal(clampLimit('not-a-number', 20), 20);
  });

  await it('validates Reddit t3 post IDs', () => {
    assert.equal(isPostTid('t3_1abc9z'), true);
    assert.equal(isPostTid('t1_1abc9z'), false);
    assert.equal(isPostTid('1abc9z'), false);
  });
});
