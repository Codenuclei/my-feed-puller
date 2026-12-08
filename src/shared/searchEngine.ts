import type {
  FacetBucket,
  FeedPostItem,
  FeedTimeframe,
  PostKindFilter,
  SearchFacets,
  SearchResponse,
  SearchResultItem,
  SearchSort,
  SuggestItem,
  SuggestResponse,
} from './api';

type FieldName =
  | 'title'
  | 'body'
  | 'subreddit'
  | 'author'
  | 'domain'
  | 'flair';

const FIELD_WEIGHTS: Record<FieldName, number> = {
  title: 3.5,
  flair: 1.8,
  subreddit: 1.6,
  author: 1.5,
  domain: 1.3,
  body: 1.0,
};

const FIELDS: readonly FieldName[] = [
  'title',
  'body',
  'subreddit',
  'author',
  'domain',
  'flair',
];

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'has',
  'in',
  'is',
  'it',
  'of',
  'on',
  'that',
  'the',
  'to',
  'was',
  'with',
]);

const TIMEFRAME_MS: Record<FeedTimeframe, number | null> = {
  hour: 3_600_000,
  day: 86_400_000,
  week: 7 * 86_400_000,
  month: 30 * 86_400_000,
  year: 365 * 86_400_000,
  all: null,
};

export type ParsedQuery = {
  clauses: TermClause[][];
  excludedTerms: string[];
  excludedPhrases: string[];
  phrases: string[];
  subreddits: string[];
  authors: string[];
  domains: string[];
  flairs: string[];
  minScore?: number | undefined;
  minComments?: number | undefined;
  kind?: PostKindFilter | undefined;
  onlyNsfw?: boolean | undefined;
  onlyStickied?: boolean | undefined;
  allPositiveTerms: string[];
};

type TermClause = {
  value: string;
  isPrefix: boolean;
  isPhrase: boolean;
};

export type SearchQueryOptions = {
  query?: string | undefined;
  subreddits?: string[] | undefined;
  author?: string | undefined;
  domain?: string | undefined;
  flair?: string | undefined;
  minScore?: number | undefined;
  minComments?: number | undefined;
  timeframe?: FeedTimeframe | undefined;
  kind?: PostKindFilter | undefined;
  includeNsfw?: boolean | undefined;
  sort?: SearchSort | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
  fuzzy?: boolean | undefined;
};

type IndexedDoc = {
  post: FeedPostItem;
  createdAtMs: number;
  titleLower: string;
  bodyLower: string;
  fieldTokens: Record<FieldName, string[]>;
  weightedLength: number;
};

type PostingEntry = {
  weightedTf: number;
  fields: Set<FieldName>;
};

export const tokenizeText = (text: string): string[] => {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g);
  return matches ?? [];
};

const normalizeSpace = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();

const stripPrefix = (raw: string, prefix: string): string =>
  raw.toLowerCase().startsWith(prefix) ? raw.slice(prefix.length) : raw;

export const parseSearchQuery = (rawQuery: string): ParsedQuery => {
  const tokens: string[] = [];
  const tokenRegex = /-?"[^"]+"|\S+/g;
  let match: RegExpExecArray | null = tokenRegex.exec(rawQuery);
  while (match !== null) {
    tokens.push(match[0]);
    match = tokenRegex.exec(rawQuery);
  }

  const clauses: TermClause[][] = [[]];
  const excludedTerms: string[] = [];
  const excludedPhrases: string[] = [];
  const phrases: string[] = [];
  const subreddits: string[] = [];
  const authors: string[] = [];
  const domains: string[] = [];
  const flairs: string[] = [];
  const allPositiveTerms: string[] = [];

  let minScore: number | undefined;
  let minComments: number | undefined;
  let kind: PostKindFilter | undefined;
  let onlyNsfw: boolean | undefined;
  let onlyStickied: boolean | undefined;
  let negateNext = false;

  const pushPositiveClause = (clause: TermClause) => {
    const activeGroup = clauses[clauses.length - 1];
    if (activeGroup) {
      activeGroup.push(clause);
    }
  };

  for (const rawToken of tokens) {
    const upper = rawToken.toUpperCase();
    if (upper === 'AND') {
      continue;
    }
    if (upper === 'OR') {
      if ((clauses[clauses.length - 1]?.length ?? 0) > 0) {
        clauses.push([]);
      }
      continue;
    }
    if (upper === 'NOT') {
      negateNext = true;
      continue;
    }

    const isNegated = negateNext || rawToken.startsWith('-');
    negateNext = false;
    const token = rawToken.startsWith('-') ? rawToken.slice(1) : rawToken;
    if (!token) continue;

    if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
      const phraseText = normalizeSpace(token.slice(1, -1));
      if (!phraseText) continue;
      if (isNegated) {
        excludedPhrases.push(phraseText);
      } else {
        phrases.push(phraseText);
        pushPositiveClause({
          value: phraseText,
          isPrefix: false,
          isPhrase: true,
        });
        for (const word of tokenizeText(phraseText)) {
          allPositiveTerms.push(word);
        }
      }
      continue;
    }

    const lower = token.toLowerCase();
    if (lower.startsWith('subreddit:') || lower.startsWith('r/')) {
      const val = lower.startsWith('subreddit:')
        ? stripPrefix(token, 'subreddit:')
        : stripPrefix(token, 'r/');
      if (val) subreddits.push(val.replace(/\/+$/, '').toLowerCase());
      continue;
    }

    if (lower.startsWith('author:') || lower.startsWith('u/')) {
      const val = lower.startsWith('author:')
        ? stripPrefix(token, 'author:')
        : stripPrefix(token, 'u/');
      if (val) authors.push(val.replace(/\/+$/, '').toLowerCase());
      continue;
    }

    if (lower.startsWith('domain:')) {
      const val = stripPrefix(token, 'domain:').toLowerCase();
      if (val) domains.push(val);
      continue;
    }

    if (lower.startsWith('flair:')) {
      const val = stripPrefix(token, 'flair:').toLowerCase();
      if (val) flairs.push(val);
      continue;
    }

    if (lower.startsWith('min_score:')) {
      const n = Number(lower.slice('min_score:'.length));
      if (Number.isFinite(n)) minScore = n;
      continue;
    }

    if (lower.startsWith('min_comments:')) {
      const n = Number(lower.slice('min_comments:'.length));
      if (Number.isFinite(n)) minComments = n;
      continue;
    }

    if (lower === 'is:self') {
      kind = 'self';
      continue;
    }
    if (lower === 'is:link') {
      kind = 'link';
      continue;
    }
    if (lower === 'is:nsfw') {
      onlyNsfw = true;
      continue;
    }
    if (lower === 'is:stickied') {
      onlyStickied = true;
      continue;
    }

    const isPrefix = lower.endsWith('*') && lower.length > 2;
    const cleanTerm = tokenizeText(isPrefix ? lower.slice(0, -1) : lower).join('');
    if (!cleanTerm) continue;

    if (isNegated) {
      excludedTerms.push(cleanTerm);
    } else {
      pushPositiveClause({
        value: cleanTerm,
        isPrefix,
        isPhrase: false,
      });
      allPositiveTerms.push(cleanTerm);
    }
  }

  const nonEmptyClauses = clauses.filter((group) => group.length > 0);

  return {
    clauses: nonEmptyClauses,
    excludedTerms,
    excludedPhrases,
    phrases,
    subreddits,
    authors,
    domains,
    flairs,
    minScore,
    minComments,
    kind,
    onlyNsfw,
    onlyStickied,
    allPositiveTerms,
  };
};

const damerauLevenshtein = (a: string, b: string, maxDist: number): number => {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp: number[] = new Array<number>(rows * cols).fill(0);

  for (let i = 0; i < rows; i++) dp[i * cols] = i;
  for (let j = 0; j < cols; j++) dp[j] = j;

  for (let i = 1; i < rows; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const del = (dp[(i - 1) * cols + j] ?? 0) + 1;
      const ins = (dp[i * cols + (j - 1)] ?? 0) + 1;
      const sub = (dp[(i - 1) * cols + (j - 1)] ?? 0) + cost;
      let val = Math.min(del, ins, sub);

      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        val = Math.min(val, (dp[(i - 2) * cols + (j - 2)] ?? 0) + cost);
      }

      dp[i * cols + j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }

  return dp[(rows - 1) * cols + (cols - 1)] ?? maxDist + 1;
};

const highlightText = (text: string, terms: readonly string[]): string => {
  if (terms.length === 0 || !text) return text;
  const unique = Array.from(
    new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2))
  ).sort((a, b) => b.length - a.length);
  if (unique.length === 0) return text;

  const escaped = unique.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  return text.replace(regex, '[[$1]]');
};

const buildSnippet = (
  post: FeedPostItem,
  terms: readonly string[]
): string => {
  const source = post.body && post.body.trim().length > 0 ? post.body : post.title;
  const clean = source.replace(/\s+/g, ' ').trim();
  if (clean.length <= 180) {
    return highlightText(clean, terms);
  }

  const lower = clean.toLowerCase();
  let matchIndex = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx !== -1 && (matchIndex === -1 || idx < matchIndex)) {
      matchIndex = idx;
    }
  }

  const start = matchIndex > 50 ? Math.max(0, matchIndex - 50) : 0;
  const slice = clean.slice(start, start + 180);
  const prefix = start > 0 ? '…' : '';
  const suffix = start + 180 < clean.length ? '…' : '';
  return `${prefix}${highlightText(slice, terms)}${suffix}`;
};

const toBuckets = (
  counts: Map<string, number>,
  maxItems = 8
): FacetBucket[] =>
  Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, maxItems);

const VALID_SORTS: readonly SearchSort[] = [
  'relevance',
  'score',
  'new',
  'comments',
  'hot',
];

export const parseSearchSort = (raw: string | undefined): SearchSort => {
  if (!raw) return 'relevance';
  const lower = raw.toLowerCase();
  return VALID_SORTS.find((item) => item === lower) ?? 'relevance';
};

export class FeedSearchEngine {
  private docs = new Map<string, IndexedDoc>();
  private inverted = new Map<string, Map<string, PostingEntry>>();
  private totalWeightedLength = 0;

  get size(): number {
    return this.docs.size;
  }

  clear(): void {
    this.docs.clear();
    this.inverted.clear();
    this.totalWeightedLength = 0;
  }

  upsertMany(posts: readonly FeedPostItem[]): void {
    for (const post of posts) {
      this.upsert(post);
    }
  }

  removeBySubreddit(subredditName: string): number {
    const target = subredditName.toLowerCase();
    let removed = 0;
    for (const [id, doc] of this.docs.entries()) {
      if (doc.post.subredditName.toLowerCase() === target) {
        this.remove(id);
        removed++;
      }
    }
    return removed;
  }

  remove(postId: string): void {
    const existing = this.docs.get(postId);
    if (!existing) return;

    this.totalWeightedLength = Math.max(
      0,
      this.totalWeightedLength - existing.weightedLength
    );

    const seenTerms = new Set<string>();
    for (const field of FIELDS) {
      for (const term of existing.fieldTokens[field]) {
        seenTerms.add(term);
      }
    }

    for (const term of seenTerms) {
      const postings = this.inverted.get(term);
      if (postings) {
        postings.delete(postId);
        if (postings.size === 0) {
          this.inverted.delete(term);
        }
      }
    }

    this.docs.delete(postId);
  }

  upsert(post: FeedPostItem): void {
    if (this.docs.has(post.id)) {
      this.remove(post.id);
    }

    const fieldTokens: Record<FieldName, string[]> = {
      title: tokenizeText(post.title),
      body: tokenizeText(post.body ?? ''),
      subreddit: tokenizeText(post.subredditName),
      author: tokenizeText(post.authorName),
      domain: tokenizeText(post.domain),
      flair: tokenizeText(post.flairText ?? ''),
    };

    let weightedLength = 0;
    const docPostings = new Map<string, PostingEntry>();

    for (const field of FIELDS) {
      const weight = FIELD_WEIGHTS[field];
      const tokens = fieldTokens[field];
      weightedLength += tokens.length * weight;

      for (const term of tokens) {
        const entry = docPostings.get(term);
        if (entry) {
          entry.weightedTf += weight;
          entry.fields.add(field);
        } else {
          docPostings.set(term, {
            weightedTf: weight,
            fields: new Set([field]),
          });
        }
      }
    }

    const parsedDate = Date.parse(post.createdAt);
    const createdAtMs = Number.isNaN(parsedDate) ? Date.now() : parsedDate;

    const doc: IndexedDoc = {
      post,
      createdAtMs,
      titleLower: normalizeSpace(post.title),
      bodyLower: normalizeSpace(post.body ?? ''),
      fieldTokens,
      weightedLength: Math.max(1, weightedLength),
    };

    this.docs.set(post.id, doc);
    this.totalWeightedLength += doc.weightedLength;

    for (const [term, posting] of docPostings.entries()) {
      let termMap = this.inverted.get(term);
      if (!termMap) {
        termMap = new Map<string, PostingEntry>();
        this.inverted.set(term, termMap);
      }
      termMap.set(post.id, posting);
    }
  }

  getAllPosts(): FeedPostItem[] {
    return Array.from(this.docs.values()).map((doc) => doc.post);
  }

  private resolveTermsForClause(
    clause: TermClause,
    allowFuzzy: boolean
  ): { matchedTerms: string[]; fuzzyUsed: boolean } {
    if (clause.isPhrase) {
      return { matchedTerms: [], fuzzyUsed: false };
    }

    if (clause.isPrefix) {
      const matched: string[] = [];
      for (const vocabTerm of this.inverted.keys()) {
        if (vocabTerm.startsWith(clause.value)) {
          matched.push(vocabTerm);
        }
      }
      return { matchedTerms: matched, fuzzyUsed: false };
    }

    if (this.inverted.has(clause.value)) {
      return { matchedTerms: [clause.value], fuzzyUsed: false };
    }

    if (!allowFuzzy || clause.value.length < 4) {
      return { matchedTerms: [], fuzzyUsed: false };
    }

    const maxDist = clause.value.length >= 7 ? 2 : 1;
    const fuzzyMatches: string[] = [];
    for (const vocabTerm of this.inverted.keys()) {
      if (damerauLevenshtein(clause.value, vocabTerm, maxDist) <= maxDist) {
        fuzzyMatches.push(vocabTerm);
      }
    }
    return {
      matchedTerms: fuzzyMatches,
      fuzzyUsed: fuzzyMatches.length > 0,
    };
  }

  private evaluateClause(
    clause: TermClause,
    allowFuzzy: boolean
  ): {
    scores: Map<string, { bm25: number; fields: Set<FieldName> }>;
    fuzzyUsed: boolean;
  } {
    const scores = new Map<string, { bm25: number; fields: Set<FieldName> }>();
    const totalDocs = Math.max(1, this.docs.size);
    const avgDocLen = Math.max(1, this.totalWeightedLength / totalDocs);
    const k1 = 1.5;
    const b = 0.75;

    if (clause.isPhrase) {
      const phraseWords = tokenizeText(clause.value);
      const anchor =
        phraseWords.find((w) => !STOP_WORDS.has(w)) ?? phraseWords[0];
      const candidates = anchor
        ? Array.from(this.inverted.get(anchor)?.keys() ?? [])
        : Array.from(this.docs.keys());

      for (const docId of candidates) {
        const doc = this.docs.get(docId);
        if (!doc) continue;
        const inTitle = doc.titleLower.includes(clause.value);
        const inBody = doc.bodyLower.includes(clause.value);
        if (!inTitle && !inBody) continue;

        const fields = new Set<FieldName>();
        if (inTitle) fields.add('title');
        if (inBody) fields.add('body');
        const boost = (inTitle ? 8 : 0) + (inBody ? 3 : 0);
        scores.set(docId, { bm25: boost, fields });
      }
      return { scores, fuzzyUsed: false };
    }

    const { matchedTerms, fuzzyUsed } = this.resolveTermsForClause(
      clause,
      allowFuzzy
    );

    for (const term of matchedTerms) {
      const postings = this.inverted.get(term);
      if (!postings) continue;
      const df = postings.size;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));

      for (const [docId, posting] of postings.entries()) {
        const doc = this.docs.get(docId);
        if (!doc) continue;
        const tf = posting.weightedTf;
        const denom = tf + k1 * (1 - b + b * (doc.weightedLength / avgDocLen));
        const bm25 =
          idf * ((tf * (k1 + 1)) / Math.max(0.0001, denom)) *
          (fuzzyUsed ? 0.75 : 1);

        const existing = scores.get(docId);
        if (existing) {
          existing.bm25 += bm25;
          for (const f of posting.fields) existing.fields.add(f);
        } else {
          scores.set(docId, { bm25, fields: new Set(posting.fields) });
        }
      }
    }

    return { scores, fuzzyUsed };
  }

  private matchesFilters(
    doc: IndexedDoc,
    parsed: ParsedQuery,
    opts: SearchQueryOptions,
    nowMs: number
  ): boolean {
    const { post } = doc;

    if (opts.includeNsfw === false && post.nsfw) {
      return false;
    }

    const subFilters = new Set<string>([
      ...parsed.subreddits,
      ...(opts.subreddits ?? []).map((s) => s.toLowerCase()),
    ]);
    if (
      subFilters.size > 0 &&
      !subFilters.has(post.subredditName.toLowerCase())
    ) {
      return false;
    }

    const authorFilters = new Set<string>([
      ...parsed.authors,
      ...(opts.author ? [opts.author.toLowerCase()] : []),
    ]);
    if (
      authorFilters.size > 0 &&
      !authorFilters.has(post.authorName.toLowerCase())
    ) {
      return false;
    }

    const domainFilters = [
      ...parsed.domains,
      ...(opts.domain ? [opts.domain.toLowerCase()] : []),
    ];
    if (
      domainFilters.length > 0 &&
      !domainFilters.some((d) => post.domain.toLowerCase().includes(d))
    ) {
      return false;
    }

    const flairFilters = [
      ...parsed.flairs,
      ...(opts.flair ? [opts.flair.toLowerCase()] : []),
    ];
    if (flairFilters.length > 0) {
      const postFlair = (post.flairText ?? '').toLowerCase();
      if (!flairFilters.some((f) => postFlair.includes(f))) {
        return false;
      }
    }

    const minScore = opts.minScore ?? parsed.minScore;
    if (typeof minScore === 'number' && post.score < minScore) {
      return false;
    }

    const minComments = opts.minComments ?? parsed.minComments;
    if (
      typeof minComments === 'number' &&
      post.numberOfComments < minComments
    ) {
      return false;
    }

    const kind =
      opts.kind && opts.kind !== 'all' ? opts.kind : parsed.kind ?? 'all';
    if (kind === 'self' && !post.isSelf) return false;
    if (kind === 'link' && post.isSelf) return false;

    if (parsed.onlyNsfw && !post.nsfw) return false;
    if (parsed.onlyStickied && !post.stickied) return false;

    const timeframe = opts.timeframe ?? 'all';
    const windowMs = TIMEFRAME_MS[timeframe];
    if (windowMs !== null && nowMs - doc.createdAtMs > windowMs) {
      return false;
    }

    for (const excluded of parsed.excludedTerms) {
      if (this.inverted.get(excluded)?.has(post.id)) {
        return false;
      }
    }

    for (const excludedPhrase of parsed.excludedPhrases) {
      if (
        doc.titleLower.includes(excludedPhrase) ||
        doc.bodyLower.includes(excludedPhrase)
      ) {
        return false;
      }
    }

    return true;
  }

  search(opts: SearchQueryOptions): SearchResponse {
    const startMs = performance.now();
    const rawQuery = (opts.query ?? '').trim();
    const parsed = parseSearchQuery(rawQuery);
    const sort = opts.sort ?? 'relevance';
    const timeframe = opts.timeframe ?? 'all';
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.max(1, Math.min(100, opts.limit ?? 20));
    const nowMs = Date.now();

    let fuzzyApplied = false;
    const candidateMap = new Map<
      string,
      { bm25: number; fields: Set<FieldName> }
    >();

    if (parsed.clauses.length === 0) {
      for (const [docId, doc] of this.docs.entries()) {
        if (this.matchesFilters(doc, parsed, opts, nowMs)) {
          candidateMap.set(docId, { bm25: 0, fields: new Set() });
        }
      }
    } else {
      const runClauses = (allowFuzzy: boolean) => {
        const union = new Map<
          string,
          { bm25: number; fields: Set<FieldName> }
        >();
        let usedFuzzy = false;

        for (const andGroup of parsed.clauses) {
          let groupDocs: Map<
            string,
            { bm25: number; fields: Set<FieldName> }
          > | null = null;

          for (const clause of andGroup) {
            const { scores, fuzzyUsed } = this.evaluateClause(
              clause,
              allowFuzzy
            );
            if (fuzzyUsed) usedFuzzy = true;

            if (groupDocs === null) {
              groupDocs = scores;
            } else {
              const intersected = new Map<
                string,
                { bm25: number; fields: Set<FieldName> }
              >();
              for (const [docId, currentVal] of groupDocs.entries()) {
                const nextVal = scores.get(docId);
                if (!nextVal) continue;
                const combinedFields = new Set(currentVal.fields);
                for (const f of nextVal.fields) combinedFields.add(f);
                intersected.set(docId, {
                  bm25: currentVal.bm25 + nextVal.bm25,
                  fields: combinedFields,
                });
              }
              groupDocs = intersected;
            }
          }

          if (!groupDocs) continue;
          for (const [docId, val] of groupDocs.entries()) {
            const doc = this.docs.get(docId);
            if (!doc || !this.matchesFilters(doc, parsed, opts, nowMs)) {
              continue;
            }
            const prev = union.get(docId);
            if (prev) {
              const mergedFields = new Set(prev.fields);
              for (const f of val.fields) mergedFields.add(f);
              union.set(docId, {
                bm25: Math.max(prev.bm25, val.bm25),
                fields: mergedFields,
              });
            } else {
              union.set(docId, val);
            }
          }
        }

        return { union, usedFuzzy };
      };

      const exactAttempt = runClauses(false);
      if (exactAttempt.union.size > 0 || opts.fuzzy === false) {
        for (const [k, v] of exactAttempt.union.entries()) {
          candidateMap.set(k, v);
        }
      } else {
        const fuzzyAttempt = runClauses(true);
        fuzzyApplied = fuzzyAttempt.usedFuzzy;
        for (const [k, v] of fuzzyAttempt.union.entries()) {
          candidateMap.set(k, v);
        }
      }
    }

    const subredditCounts = new Map<string, number>();
    const domainCounts = new Map<string, number>();
    const flairCounts = new Map<string, number>();
    const authorCounts = new Map<string, number>();
    let selfCount = 0;
    let linkCount = 0;

    type ScoredDoc = {
      doc: IndexedDoc;
      rankScore: number;
      fields: FieldName[];
    };

    const scoredList: ScoredDoc[] = [];

    for (const [docId, matchInfo] of candidateMap.entries()) {
      const doc = this.docs.get(docId);
      if (!doc) continue;
      const { post } = doc;

      subredditCounts.set(
        post.subredditName,
        (subredditCounts.get(post.subredditName) ?? 0) + 1
      );
      domainCounts.set(post.domain, (domainCounts.get(post.domain) ?? 0) + 1);
      authorCounts.set(
        post.authorName,
        (authorCounts.get(post.authorName) ?? 0) + 1
      );
      if (post.flairText && post.flairText.trim().length > 0) {
        const cleanFlair = post.flairText.trim();
        flairCounts.set(cleanFlair, (flairCounts.get(cleanFlair) ?? 0) + 1);
      }
      if (post.isSelf) selfCount++;
      else linkCount++;

      const ageHours = Math.max(0.25, (nowMs - doc.createdAtMs) / 3_600_000);
      const popularityBoost = Math.log10(Math.max(1, post.score) + 10) * 0.45;
      const recencyBoost = 1 / Math.pow(ageHours + 2, 0.35);

      let rankScore = matchInfo.bm25;
      if (sort === 'relevance') {
        rankScore =
          parsed.clauses.length > 0
            ? matchInfo.bm25 + popularityBoost + recencyBoost
            : popularityBoost + recencyBoost;
      } else if (sort === 'hot') {
        rankScore =
          (Math.log10(Math.max(1, post.score) + 1) +
            post.numberOfComments * 0.02) /
          Math.pow(ageHours + 2, 1.4);
      } else if (sort === 'score') {
        rankScore = post.score;
      } else if (sort === 'comments') {
        rankScore = post.numberOfComments;
      } else if (sort === 'new') {
        rankScore = doc.createdAtMs;
      }

      scoredList.push({
        doc,
        rankScore,
        fields: Array.from(matchInfo.fields),
      });
    }

    scoredList.sort((a, b) => b.rankScore - a.rankScore);

    const pageSlice = scoredList.slice(offset, offset + limit);
    const results: SearchResultItem[] = pageSlice.map((entry) => ({
      post: entry.doc.post,
      relevanceScore: Number(entry.rankScore.toFixed(4)),
      matchedFields: entry.fields,
      snippet: buildSnippet(entry.doc.post, parsed.allPositiveTerms),
      highlightedTitle: highlightText(
        entry.doc.post.title,
        parsed.allPositiveTerms
      ),
    }));

    const facets: SearchFacets = {
      subreddits: toBuckets(subredditCounts, 10),
      domains: toBuckets(domainCounts, 8),
      flairs: toBuckets(flairCounts, 8),
      authors: toBuckets(authorCounts, 8),
      kinds: {
        self: selfCount,
        link: linkCount,
      },
    };

    const tookMs = Number((performance.now() - startMs).toFixed(2));

    return {
      type: 'search',
      query: rawQuery,
      normalizedQuery: parsed.allPositiveTerms.join(' '),
      sort,
      timeframe,
      totalMatches: scoredList.length,
      totalIndexedPosts: this.docs.size,
      offset,
      limit,
      hasMore: offset + limit < scoredList.length,
      fuzzyApplied,
      tookMs,
      results,
      facets,
    };
  }

  suggest(rawPrefix: string, limit = 8): SuggestResponse {
    const startMs = performance.now();
    const prefix = rawPrefix.trim().toLowerCase().replace(/^r\//, '');
    const maxItems = Math.max(1, Math.min(20, limit));

    if (!prefix) {
      const topSubs = new Map<string, number>();
      for (const doc of this.docs.values()) {
        topSubs.set(
          doc.post.subredditName,
          (topSubs.get(doc.post.subredditName) ?? 0) + 1
        );
      }
      const suggestions: SuggestItem[] = Array.from(topSubs.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, maxItems)
        .map(([name, count]) => ({
          text: `r/${name}`,
          kind: 'subreddit',
          score: count,
          subreddit: name,
        }));

      return {
        type: 'suggest',
        prefix: rawPrefix,
        tookMs: Number((performance.now() - startMs).toFixed(2)),
        suggestions,
      };
    }

    const suggestions: SuggestItem[] = [];
    const seen = new Set<string>();

    const subCounts = new Map<string, number>();
    const authorCounts = new Map<string, number>();
    const domainCounts = new Map<string, number>();

    for (const doc of this.docs.values()) {
      const { post } = doc;
      if (post.subredditName.toLowerCase().startsWith(prefix)) {
        subCounts.set(
          post.subredditName,
          (subCounts.get(post.subredditName) ?? 0) + 1
        );
      }
      if (post.authorName.toLowerCase().startsWith(prefix)) {
        authorCounts.set(
          post.authorName,
          (authorCounts.get(post.authorName) ?? 0) + 1
        );
      }
      if (post.domain.toLowerCase().includes(prefix)) {
        domainCounts.set(post.domain, (domainCounts.get(post.domain) ?? 0) + 1);
      }
    }

    for (const [sub, count] of subCounts.entries()) {
      const text = `r/${sub}`;
      if (!seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase());
        suggestions.push({
          text,
          kind: 'subreddit',
          score: count * 5,
          subreddit: sub,
        });
      }
    }

    for (const [term, postings] of this.inverted.entries()) {
      if (term.startsWith(prefix) && !STOP_WORDS.has(term) && term.length >= 2) {
        if (!seen.has(term)) {
          seen.add(term);
          suggestions.push({
            text: term,
            kind: 'term',
            score: postings.size * 2,
          });
        }
      }
    }

    for (const [author, count] of authorCounts.entries()) {
      const text = `u/${author}`;
      if (!seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase());
        suggestions.push({
          text,
          kind: 'author',
          score: count * 2,
        });
      }
    }

    for (const [domain, count] of domainCounts.entries()) {
      const text = `domain:${domain}`;
      if (!seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase());
        suggestions.push({
          text,
          kind: 'domain',
          score: count * 1.5,
        });
      }
    }

    for (const doc of this.docs.values()) {
      if (doc.titleLower.includes(prefix)) {
        const key = `title:${doc.post.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          suggestions.push({
            text: doc.post.title,
            kind: 'title',
            score: Math.log10(Math.max(1, doc.post.score) + 10),
            subreddit: doc.post.subredditName,
            postId: doc.post.id,
          });
        }
      }
    }

    suggestions.sort((a, b) => b.score - a.score);

    return {
      type: 'suggest',
      prefix: rawPrefix,
      tookMs: Number((performance.now() - startMs).toFixed(2)),
      suggestions: suggestions.slice(0, maxItems),
    };
  }
}
