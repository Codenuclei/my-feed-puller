import type { FeedPostItem } from './api';

export type SocialPlatform =
  | 'reddit'
  | 'x'
  | 'twitter'
  | 'bluesky'
  | 'substack'
  | 'tiktok'
  | 'instagram'
  | 'bilibili'
  | 'youtube'
  | 'web_search';

export type SlopVerdict = 'NO' | 'MAYBE' | 'YES';

export type VerificationStatus =
  | 'verified'
  | 'pending_agent'
  | 'quarantined_slop';

export type MediaSiloRef = {
  sha256: string;
  phash: string;
  cloudinaryPublicId: string;
  cdnUrl: string;
  width?: number | undefined;
  height?: number | undefined;
  mimeType: string;
};

export type WaybackSnapshotRef = {
  canonicalUrl: string;
  mementoKey: string;
  archivedAt: string;
  warcBucketPath: string;
  status: 'queued' | 'archived';
};

export type PostSighting = {
  platform: SocialPlatform;
  profileHandle: string;
  sourceId: string;
  sourceUrl: string;
  seenAt: string;
  score: number;
};

/**
 * Minimal-pass wire envelope for webhook ingestion (~300-600 bytes).
 * Heavy media bytes are never passed through the ingestion pipeline;
 * only compact Cloudinary/pHash references are attached.
 */
export type MinimalIngressEnvelope = {
  platform: SocialPlatform;
  sourceId: string;
  profileHandle: string;
  channelOrSubreddit: string;
  title: string;
  textExcerpt?: string | undefined;
  url: string;
  publishedAt: string;
  score?: number | undefined;
  commentsCount?: number | undefined;
  flairText?: string | undefined;
  idempotencyKey?: string | undefined;
  mediaRefs?: MediaSiloRef[] | undefined;
};

export type SlopClassification = {
  verdict: SlopVerdict;
  score: number;
  reasons: string[];
  aiGeneratedWarn: boolean;
};

export type CanonicalStoryRecord = {
  canonicalId: string;
  primaryPost: FeedPostItem;
  canonicalUrl: string;
  contentHash: string;
  simhash64: string;
  slopVerdict: SlopVerdict;
  slopScore: number;
  slopReasons: string[];
  aiGeneratedWarn: boolean;
  verificationStatus: VerificationStatus;
  sightings: PostSighting[];
  platformsSeen: SocialPlatform[];
  mediaRefs: MediaSiloRef[];
  wayback: WaybackSnapshotRef;
  firstSeenAt: string;
  lastSeenAt: string;
};

const VALID_PLATFORMS: readonly SocialPlatform[] = [
  'reddit',
  'x',
  'twitter',
  'bluesky',
  'substack',
  'tiktok',
  'instagram',
  'bilibili',
  'youtube',
  'web_search',
];

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'igshid',
  'si',
  'ref',
  'ref_src',
]);

const SIMHASH_STOP_WORDS = new Set([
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
  'or',
  'that',
  'the',
  'to',
  'today',
  'was',
  'with',
]);

const AI_SLOP_PATTERNS: readonly {
  pattern: RegExp;
  weight: number;
  reason: string;
}[] = [
  {
    pattern:
      /\b(delve into|tapestry of|testament to|ever-evolving landscape|game-changer|unlock the power)\b/i,
    weight: 0.32,
    reason: 'synthetic_llm_cliche_phrase',
  },
  {
    pattern:
      /\b(in conclusion,?|as an ai|regenerate response|here'?s a breakdown|let'?s dive in)\b/i,
    weight: 0.45,
    reason: 'llm_boilerplate_marker',
  },
  {
    pattern:
      /\b(100% guaranteed|you won'?t believe|shocking truth|doctors hate|click here to claim|airdrop)\b/i,
    weight: 0.42,
    reason: 'engagement_bait_or_spam',
  },
  {
    pattern: /(?:🔥|🚀|💰|👇|🧵){3,}/u,
    weight: 0.25,
    reason: 'excessive_promo_emoji_burst',
  },
  {
    pattern:
      /\b(follow for more|repost to win|dm me ["']?\w+["']? for the link)\b/i,
    weight: 0.35,
    reason: 'coordinated_engagement_farming',
  },
];

const LOW_CREDIBILITY_SLOP_DOMAINS = [
  'blogspot.com',
  'medium.com',
  'linktr.ee',
  'tinyurl.com',
  'bit.ly',
];

export const parseSocialPlatform = (raw: string): SocialPlatform | null => {
  const lower = raw.trim().toLowerCase();
  return VALID_PLATFORMS.find((p) => p === lower) ?? null;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHttpUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

const parseBoundedMediaRefs = (rawJson: Record<string, unknown>): MediaSiloRef[] | undefined => {
  const refs: MediaSiloRef[] = [];

  if (Array.isArray(rawJson['mediaRefs'])) {
    for (const item of rawJson['mediaRefs'].slice(0, 4)) {
      if (!isPlainObject(item)) continue;
      const sha256 = typeof item['sha256'] === 'string' ? item['sha256'].slice(0, 64) : '';
      const phash = typeof item['phash'] === 'string' ? item['phash'].slice(0, 16) : '';
      const cloudinaryPublicId =
        typeof item['cloudinaryPublicId'] === 'string'
          ? item['cloudinaryPublicId'].slice(0, 160)
          : '';
      const cdnUrl =
        typeof item['cdnUrl'] === 'string' && isHttpUrl(item['cdnUrl'])
          ? item['cdnUrl'].slice(0, 300)
          : '';
      if (sha256 && cdnUrl) {
        refs.push({
          sha256,
          phash,
          cloudinaryPublicId: cloudinaryPublicId || `silo/${sha256.slice(0, 16)}`,
          cdnUrl,
          mimeType:
            typeof item['mimeType'] === 'string'
              ? item['mimeType'].slice(0, 40)
              : 'image/webp',
          width: typeof item['width'] === 'number' ? item['width'] : undefined,
          height: typeof item['height'] === 'number' ? item['height'] : undefined,
        });
      }
    }
  } else if (
    typeof rawJson['mediaSha256'] === 'string' &&
    rawJson['mediaSha256'].length > 0
  ) {
    const sha256 = rawJson['mediaSha256'].slice(0, 64);
    const phash =
      typeof rawJson['mediaPhash'] === 'string'
        ? rawJson['mediaPhash'].slice(0, 16)
        : '';
    const publicId = `silo/${phash.slice(0, 4) || 'raw'}/${sha256.slice(0, 16)}`;
    refs.push({
      sha256,
      phash,
      cloudinaryPublicId: publicId,
      cdnUrl: `https://res.cloudinary.com/dockyard-media/image/upload/f_auto,q_auto/${publicId}.webp`,
      mimeType: 'image/webp',
    });
  }

  return refs.length > 0 ? refs : undefined;
};

export const parseMinimalIngressEnvelope = (
  platformRaw: string,
  rawJson: unknown,
  headerIdempotency?: string
): MinimalIngressEnvelope | null => {
  const platform = parseSocialPlatform(platformRaw);
  if (!platform || !isPlainObject(rawJson)) return null;

  const sourceId =
    typeof rawJson['sourceId'] === 'string'
      ? rawJson['sourceId'].trim().slice(0, 128)
      : '';
  const title =
    typeof rawJson['title'] === 'string'
      ? rawJson['title'].trim().slice(0, 280)
      : '';
  const url =
    typeof rawJson['url'] === 'string'
      ? rawJson['url'].trim().slice(0, 1024)
      : '';

  if (!sourceId || !title || !url || !isHttpUrl(url)) return null;

  return {
    platform,
    sourceId,
    profileHandle:
      typeof rawJson['profileHandle'] === 'string'
        ? rawJson['profileHandle'].trim().slice(0, 80)
        : 'unknown',
    channelOrSubreddit:
      typeof rawJson['channelOrSubreddit'] === 'string'
        ? rawJson['channelOrSubreddit'].trim().slice(0, 80)
        : platform,
    title,
    textExcerpt:
      typeof rawJson['textExcerpt'] === 'string'
        ? rawJson['textExcerpt'].trim().slice(0, 500)
        : undefined,
    url,
    publishedAt:
      typeof rawJson['publishedAt'] === 'string'
        ? rawJson['publishedAt'].slice(0, 40)
        : new Date().toISOString(),
    score: typeof rawJson['score'] === 'number' ? rawJson['score'] : 1,
    commentsCount:
      typeof rawJson['commentsCount'] === 'number'
        ? rawJson['commentsCount']
        : 0,
    flairText:
      typeof rawJson['flairText'] === 'string'
        ? rawJson['flairText'].trim().slice(0, 64)
        : undefined,
    idempotencyKey:
      typeof rawJson['idempotencyKey'] === 'string'
        ? rawJson['idempotencyKey'].trim().slice(0, 160)
        : headerIdempotency?.trim().slice(0, 160),
    mediaRefs: parseBoundedMediaRefs(rawJson),
  };
};

export const canonicalizeUrl = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
    parsed.hash = '';
    const kept = new URLSearchParams();
    const entries = Array.from(parsed.searchParams.entries()).sort((a, b) =>
      a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])
    );
    for (const [key, val] of entries) {
      if (!TRACKING_PARAMS.has(key.toLowerCase())) {
        kept.append(key, val);
      }
    }
    const qs = kept.toString();
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol}//${parsed.host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return rawUrl.trim();
  }
};

export const fnv1a64Hex = (input: string): string => {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(input);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
};

const extractSimHashTokens = (text: string): string[] => {
  const unicodeTokens = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  const filtered = unicodeTokens.filter((t) => !SIMHASH_STOP_WORDS.has(t));
  if (filtered.length > 0) return filtered;
  if (unicodeTokens.length > 0) return unicodeTokens;

  // Fallback for non-spaced CJK scripts: overlapping 2-char shingles
  const chars = Array.from(text.trim().toLowerCase()).filter((c) => !/\s/.test(c));
  const shingles: string[] = [];
  for (let i = 0; i + 1 < chars.length; i++) {
    shingles.push(`${chars[i]}${chars[i + 1]}`);
  }
  return shingles.length > 0 ? shingles : chars;
};

export const computeSimHash64 = (text: string): string => {
  const tokens = extractSimHashTokens(text);
  if (tokens.length === 0) return '0000000000000000';

  const weights = new Array<number>(64).fill(0);
  const encoder = new TextEncoder();
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;

  for (const token of tokens) {
    let h1 = 0xcbf29ce484222325n;
    for (const byte of encoder.encode(token)) {
      h1 ^= BigInt(byte);
      h1 = (h1 * prime) & mask;
    }
    for (let bit = 0; bit < 64; bit++) {
      const bitIsOne = ((h1 >> BigInt(bit)) & 1n) === 1n;
      weights[bit] = (weights[bit] ?? 0) + (bitIsOne ? 1 : -1);
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if ((weights[bit] ?? 0) > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }
  return fingerprint.toString(16).padStart(16, '0');
};

export const hammingDistance64 = (hexA: string, hexB: string): number => {
  let xor = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    dist++;
  }
  return dist;
};

const isLowCredibilityHost = (hostname: string): boolean => {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  return LOW_CREDIBILITY_SLOP_DOMAINS.some(
    (domain) => clean === domain || clean.endsWith(`.${domain}`)
  );
};

/**
 * Deterministic dynamic pipeline (NO LLM agent on hot path):
 * outputs binary/ternary verdict:
 * - NO: clean news/content
 * - MAYBE: ambiguous -> escalate to Firecrawl + sandboxed verification agent
 * - YES: high-confidence AI slop / spam -> quarantine & mark aiGeneratedWarn=true
 */
export const classifySlopDeterministic = (params: {
  title: string;
  textExcerpt?: string | undefined;
  url: string;
}): SlopClassification => {
  const combined = `${params.title} ${params.textExcerpt ?? ''}`.trim();
  let score = 0;
  const reasons: string[] = [];

  for (const rule of AI_SLOP_PATTERNS) {
    if (rule.pattern.test(combined)) {
      score += rule.weight;
      reasons.push(rule.reason);
    }
  }

  const words = combined.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length >= 12) {
    const uniqueRatio =
      new Set(words.map((w) => w.toLowerCase())).size / words.length;
    if (uniqueRatio < 0.42) {
      score += 0.25;
      reasons.push('low_lexical_diversity');
    }
  }

  const hashtagCount = (combined.match(/#[a-z0-9_]+/gi) ?? []).length;
  if (hashtagCount >= 5) {
    score += 0.28;
    reasons.push('hashtag_stuffing');
  }

  try {
    const host = new URL(params.url).hostname;
    if (isLowCredibilityHost(host)) {
      score += 0.18;
      reasons.push('unverified_aggregator_or_shortlink');
    }
  } catch {
    // Ignore invalid URLs
  }

  const clamped = Number(Math.min(1, score).toFixed(2));
  if (clamped >= 0.65) {
    return {
      verdict: 'YES',
      score: clamped,
      reasons,
      aiGeneratedWarn: true,
    };
  }
  if (clamped >= 0.28) {
    return {
      verdict: 'MAYBE',
      score: clamped,
      reasons,
      aiGeneratedWarn: true,
    };
  }
  return {
    verdict: 'NO',
    score: clamped,
    reasons,
    aiGeneratedWarn: false,
  };
};

export const buildWaybackRef = (
  canonicalUrl: string,
  archivedAt: string
): WaybackSnapshotRef => {
  const hash = fnv1a64Hex(canonicalUrl);
  const datePrefix = archivedAt.slice(0, 10).replace(/-/g, '');
  return {
    canonicalUrl,
    mementoKey: `${datePrefix}_${hash}`,
    archivedAt,
    warcBucketPath: `s3://dockyard-wayback-warc/${datePrefix}/${hash}.warc.gz`,
    status: 'queued',
  };
};

export type IngestResult = {
  action: 'created_canonical' | 'merged_sighting' | 'deduplicated_idempotency';
  canonicalId: string;
  story: CanonicalStoryRecord;
  minimalBytes: number;
};

export class DockyardCanonicalRegistry {
  private stories = new Map<string, CanonicalStoryRecord>();
  private byContentHash = new Map<string, string>();
  private byCanonicalUrl = new Map<string, string>();
  private idempotencyMap = new Map<string, string>();

  hydrate(
    records: readonly CanonicalStoryRecord[],
    idempotencyEntries?: readonly [string, string][]
  ): void {
    this.stories.clear();
    this.byContentHash.clear();
    this.byCanonicalUrl.clear();
    this.idempotencyMap.clear();
    for (const record of records) {
      this.stories.set(record.canonicalId, record);
      this.byContentHash.set(record.contentHash, record.canonicalId);
      this.byCanonicalUrl.set(record.canonicalUrl, record.canonicalId);
      for (const sighting of record.sightings) {
        this.byCanonicalUrl.set(
          canonicalizeUrl(sighting.sourceUrl),
          record.canonicalId
        );
        this.idempotencyMap.set(
          `${sighting.platform}:${sighting.sourceId}`,
          record.canonicalId
        );
      }
    }
    if (idempotencyEntries) {
      for (const [k, v] of idempotencyEntries) {
        this.idempotencyMap.set(k, v);
      }
    }
  }

  getAllStories(): CanonicalStoryRecord[] {
    return Array.from(this.stories.values()).sort(
      (a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt)
    );
  }

  getStory(canonicalId: string): CanonicalStoryRecord | undefined {
    return this.stories.get(canonicalId);
  }

  lookupWayback(rawUrl: string): CanonicalStoryRecord | undefined {
    const normalized = canonicalizeUrl(rawUrl);
    const id = this.byCanonicalUrl.get(normalized);
    return id ? this.stories.get(id) : undefined;
  }

  ingestEnvelope(envelope: MinimalIngressEnvelope): IngestResult {
    const minimalBytes = new TextEncoder().encode(
      JSON.stringify(envelope)
    ).length;
    const idemKey =
      envelope.idempotencyKey ?? `${envelope.platform}:${envelope.sourceId}`;

    const existingIdemStoryId = this.idempotencyMap.get(idemKey);
    if (existingIdemStoryId) {
      const existingStory = this.stories.get(existingIdemStoryId);
      if (existingStory) {
        return {
          action: 'deduplicated_idempotency',
          canonicalId: existingStory.canonicalId,
          story: existingStory,
          minimalBytes,
        };
      }
    }

    const canonicalUrl = canonicalizeUrl(envelope.url);
    const textForHash = `${envelope.title} ${envelope.textExcerpt ?? ''}`.trim();
    const contentHash = fnv1a64Hex(textForHash.toLowerCase());
    const simhash64 = computeSimHash64(textForHash);

    const sighting: PostSighting = {
      platform: envelope.platform,
      profileHandle: envelope.profileHandle,
      sourceId: envelope.sourceId,
      sourceUrl: envelope.url,
      seenAt: envelope.publishedAt,
      score: envelope.score ?? 0,
    };

    let matchedId =
      this.byContentHash.get(contentHash) ??
      this.byCanonicalUrl.get(canonicalUrl);

    if (!matchedId && simhash64 !== '0000000000000000') {
      for (const [id, candidate] of this.stories.entries()) {
        if (
          candidate.simhash64 !== '0000000000000000' &&
          hammingDistance64(simhash64, candidate.simhash64) <= 6
        ) {
          matchedId = id;
          break;
        }
      }
    }

    if (matchedId) {
      const existing = this.stories.get(matchedId);
      if (existing) {
        const alreadyRecorded = existing.sightings.some(
          (s) =>
            s.platform === sighting.platform && s.sourceId === sighting.sourceId
        );
        if (!alreadyRecorded) {
          existing.sightings.push(sighting);
        }
        if (!existing.platformsSeen.includes(envelope.platform)) {
          existing.platformsSeen.push(envelope.platform);
        }
        for (const media of envelope.mediaRefs ?? []) {
          if (
            !existing.mediaRefs.some(
              (m) =>
                m.sha256 === media.sha256 ||
                (Boolean(media.phash) && m.phash === media.phash)
            )
          ) {
            existing.mediaRefs.push(media);
          }
        }
        existing.lastSeenAt = envelope.publishedAt;
        if ((envelope.score ?? 0) > existing.primaryPost.score) {
          existing.primaryPost.score =
            envelope.score ?? existing.primaryPost.score;
        }
        this.byCanonicalUrl.set(canonicalUrl, existing.canonicalId);
        this.idempotencyMap.set(idemKey, existing.canonicalId);

        return {
          action: 'merged_sighting',
          canonicalId: existing.canonicalId,
          story: existing,
          minimalBytes,
        };
      }
    }

    const slop = classifySlopDeterministic({
      title: envelope.title,
      textExcerpt: envelope.textExcerpt,
      url: envelope.url,
    });

    const verificationStatus: VerificationStatus =
      slop.verdict === 'YES'
        ? 'quarantined_slop'
        : slop.verdict === 'MAYBE'
          ? 'pending_agent'
          : 'verified';

    const canonicalId = `canon_${contentHash.slice(0, 12)}_${fnv1a64Hex(
      `${envelope.platform}:${envelope.sourceId}`
    ).slice(0, 8)}`;

    let domain: string;
    try {
      domain = new URL(canonicalUrl).hostname.replace(/^www\./, '');
    } catch {
      domain = `${envelope.platform}.social`;
    }

    const primaryPost: FeedPostItem = {
      id: canonicalId,
      title: envelope.title,
      authorName: envelope.profileHandle,
      subredditName: envelope.channelOrSubreddit || envelope.platform,
      permalink: envelope.url,
      url: canonicalUrl,
      domain,
      score: envelope.score ?? 1,
      numberOfComments: envelope.commentsCount ?? 0,
      createdAt: envelope.publishedAt,
      body: envelope.textExcerpt,
      thumbnailUrl: envelope.mediaRefs?.[0]?.cdnUrl,
      previewImageUrl: envelope.mediaRefs?.[0]?.cdnUrl,
      flairText:
        envelope.flairText ??
        (slop.aiGeneratedWarn
          ? `AI/Slop Watch (${slop.verdict})`
          : envelope.platform.toUpperCase()),
      stickied: false,
      nsfw: false,
      spoiler: false,
      locked: false,
      isSelf: false,
    };

    const story: CanonicalStoryRecord = {
      canonicalId,
      primaryPost,
      canonicalUrl,
      contentHash,
      simhash64,
      slopVerdict: slop.verdict,
      slopScore: slop.score,
      slopReasons: slop.reasons,
      aiGeneratedWarn: slop.aiGeneratedWarn,
      verificationStatus,
      sightings: [sighting],
      platformsSeen: [envelope.platform],
      mediaRefs: envelope.mediaRefs ?? [],
      wayback: buildWaybackRef(canonicalUrl, envelope.publishedAt),
      firstSeenAt: envelope.publishedAt,
      lastSeenAt: envelope.publishedAt,
    };

    this.stories.set(canonicalId, story);
    this.byContentHash.set(contentHash, canonicalId);
    this.byCanonicalUrl.set(canonicalUrl, canonicalId);
    this.idempotencyMap.set(idemKey, canonicalId);

    return {
      action: 'created_canonical',
      canonicalId,
      story,
      minimalBytes,
    };
  }
}
