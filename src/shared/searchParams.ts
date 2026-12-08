import type { FeedTimeframe, PostKindFilter } from './api';
import type { SearchQueryOptions } from './searchEngine';
import { parseSearchSort } from './searchEngine';

const VALID_TIMEFRAMES: readonly FeedTimeframe[] = [
  'hour',
  'day',
  'week',
  'month',
  'year',
  'all',
];

const parseTimeframe = (raw: string | undefined): FeedTimeframe => {
  if (!raw) return 'all';
  const lower = raw.toLowerCase();
  return VALID_TIMEFRAMES.find((item) => item === lower) ?? 'all';
};

const parseKind = (raw: string | undefined): PostKindFilter => {
  if (raw === 'self' || raw === 'link') return raw;
  return 'all';
};

const parseOptionalInt = (raw: string | undefined): number | undefined => {
  if (!raw || raw.trim().length === 0) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
};

export const parseSearchQueryParams = (
  getParam: (key: string) => string | undefined
): SearchQueryOptions => {
  const rawSubs =
    getParam('subreddits') ?? getParam('subreddit') ?? undefined;
  const subreddits = rawSubs
    ? rawSubs
        .split(',')
        .map((s) => s.trim().replace(/^\/?r\//i, ''))
        .filter((s) => s.length > 0)
    : undefined;

  const limitRaw = parseOptionalInt(getParam('limit'));
  const offsetRaw = parseOptionalInt(getParam('offset'));

  return {
    query: getParam('q') ?? getParam('query') ?? '',
    subreddits,
    author: getParam('author')?.replace(/^\/?u\//i, '').trim() || undefined,
    domain: getParam('domain')?.trim() || undefined,
    flair: getParam('flair')?.trim() || undefined,
    minScore: parseOptionalInt(getParam('minScore')),
    minComments: parseOptionalInt(getParam('minComments')),
    timeframe: parseTimeframe(getParam('timeframe')),
    kind: parseKind(getParam('kind')),
    includeNsfw: getParam('includeNsfw') !== '0',
    sort: parseSearchSort(getParam('sort')),
    offset: typeof offsetRaw === 'number' ? Math.max(0, offsetRaw) : 0,
    limit:
      typeof limitRaw === 'number'
        ? Math.max(1, Math.min(100, limitRaw))
        : 20,
    fuzzy: getParam('fuzzy') !== '0',
  };
};
