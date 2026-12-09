import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { redis } from '@devvit/web/server';
import type { ApiErrorResponse } from '../../shared/api';
import type { CanonicalStoryRecord } from '../../shared/dockyard';
import {
  DockyardCanonicalRegistry,
  parseMinimalIngressEnvelope,
} from '../../shared/dockyard';
import { indexPostsIntoCentralStore } from '../core/monitor';

const DOCKYARD_STORIES_KEY = 'dockyard:stories:v1';
const MAX_STORIES = 400;
const MAX_BODY_BYTES = 32_768;

const registry = new DockyardCanonicalRegistry();
let hydrated = false;

const isStoryRecordArray = (value: unknown): value is CanonicalStoryRecord[] =>
  Array.isArray(value) &&
  value.every(
    (item) =>
      typeof item === 'object' &&
      item !== null &&
      'canonicalId' in item &&
      typeof item.canonicalId === 'string'
  );

const ensureHydrated = async (): Promise<void> => {
  if (hydrated) return;
  const raw = await redis.get(DOCKYARD_STORIES_KEY);
  if (raw) {
    const parsed: unknown = JSON.parse(raw);
    if (isStoryRecordArray(parsed)) {
      registry.hydrate(parsed);
    }
  }
  hydrated = true;
};

const persistStories = async (): Promise<void> => {
  const trimmed = registry.getAllStories().slice(0, MAX_STORIES);
  if (trimmed.length < registry.getAllStories().length) {
    registry.hydrate(trimmed);
  }
  await redis.set(DOCKYARD_STORIES_KEY, JSON.stringify(trimmed));
};

const verifyWebhookSignature = (
  rawBody: string,
  headerSig: string | undefined,
  secret: string | undefined
): boolean => {
  const cleanSecret = secret?.trim();
  if (!cleanSecret) {
    return process.env['DOCKYARD_ALLOW_INSECURE_DEV'] === '1' || !secret;
  }
  if (!headerSig) return false;
  const expected = `sha256=${createHmac('sha256', cleanSecret)
    .update(rawBody)
    .digest('hex')}`;
  const bufA = Buffer.from(headerSig);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
};

export const webhooks = new Hono();

webhooks.post('/ingest/:platform', async (c) => {
  const contentLength = Number(c.req.header('content-length') ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'Payload exceeds 32KB minimal-pass limit' },
      413
    );
  }

  const platformParam = c.req.param('platform');
  const rawBody = await c.req.text();
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'Payload exceeds 32KB minimal-pass limit' },
      413
    );
  }

  const secret = process.env['DOCKYARD_WEBHOOK_SECRET'];
  if (
    !verifyWebhookSignature(
      rawBody,
      c.req.header('x-webhook-signature'),
      secret
    )
  ) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'Invalid webhook HMAC signature' },
      401
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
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
          'Invalid envelope: valid platform, sourceId, title, and http(s) url are required.',
      },
      400
    );
  }

  await ensureHydrated();
  const result = registry.ingestEnvelope(envelope);
  if (result.action !== 'deduplicated_idempotency') {
    await persistStories();
    if (result.story.slopVerdict !== 'YES') {
      await indexPostsIntoCentralStore([result.story.primaryPost]);
    }
  }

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

webhooks.get('/stories', async (c) => {
  await ensureHydrated();
  const includeSlop = c.req.query('includeSlop') === '1';
  const stories = registry
    .getAllStories()
    .filter((s) => includeSlop || s.slopVerdict !== 'YES');

  return c.json({
    type: 'dockyard-stories',
    totalStories: stories.length,
    stories,
  });
});

webhooks.get('/stories/:canonicalId/sightings', async (c) => {
  await ensureHydrated();
  const canonicalId = c.req.param('canonicalId');
  const story = registry.getStory(canonicalId);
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

webhooks.get('/wayback', async (c) => {
  await ensureHydrated();
  const rawUrl = c.req.query('url') ?? '';
  if (!rawUrl.trim()) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'url query param is required' },
      400
    );
  }
  const match = registry.lookupWayback(rawUrl);
  if (!match) {
    return c.json<ApiErrorResponse>(
      { status: 'error', message: 'No archived snapshot found for URL' },
      404
    );
  }
  return c.json({
    type: 'wayback-lookup',
    canonicalId: match.canonicalId,
    wayback: match.wayback,
    slopVerdict: match.slopVerdict,
  });
});
