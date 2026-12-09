import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DockyardCanonicalRegistry,
  canonicalizeUrl,
  classifySlopDeterministic,
  computeSimHash64,
  hammingDistance64,
} from '../../shared/dockyard';

void describe('Dockyard dynamic pipeline & canonical deduplication', async () => {
  await it('canonicalizes URLs while preserving repeated params and non-tracking t/s', () => {
    const clean = canonicalizeUrl(
      'https://www.Example.com/news/ai-chip/?utm_source=x&fbclid=123&t=45&tag=a&tag=b#top'
    );
    assert.equal(clean, 'https://example.com/news/ai-chip?t=45&tag=a&tag=b');
  });

  await it('computes non-zero SimHash64 for CJK and small Hamming distance for near-duplicates', () => {
    const h1 = computeSimHash64(
      'Nvidia announces new AI inference accelerator chips for data centers'
    );
    const h2 = computeSimHash64(
      'Nvidia announces new AI inference accelerator chips for data centers today'
    );
    assert.ok(hammingDistance64(h1, h2) <= 6);

    const cjk = computeSimHash64('人工智能芯片架构发布');
    assert.notEqual(cjk, '0000000000000000');
  });

  await it('flags AI slop deterministically with YES/MAYBE/NO verdicts', () => {
    const slop = classifySlopDeterministic({
      title: 'Shocking truth! Let us delve into the tapestry of this game-changer 🚀🚀🚀🔥',
      textExcerpt: 'In conclusion, as an AI, here is a breakdown. Follow for more! #ai #crypto #web3 #tech #news #viral',
      url: 'https://bit.ly/free-airdrop',
    });
    assert.equal(slop.verdict, 'YES');
    assert.equal(slop.aiGeneratedWarn, true);

    const clean = classifySlopDeterministic({
      title: 'TypeScript 7.1 RC ships native compiler speedups',
      textExcerpt: 'Release notes covering incremental build benchmarks.',
      url: 'https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-rc/',
    });
    assert.equal(clean.verdict, 'NO');
    assert.equal(clean.aiGeneratedWarn, false);
  });

  await it('merges cross-platform reposts into ONE canonical story while preserving all sightings', () => {
    const registry = new DockyardCanonicalRegistry();
    const first = registry.ingestEnvelope({
      platform: 'reddit',
      sourceId: 't3_abc',
      profileHandle: 'esporx',
      channelOrSubreddit: 'technology',
      title: 'Nvidia announces new AI inference chip architecture',
      url: 'https://news.example.com/nvidia-chip?utm_source=reddit',
      publishedAt: '2026-12-08T01:00:00Z',
      score: 500,
    });
    const second = registry.ingestEnvelope({
      platform: 'bluesky',
      sourceId: 'at://did:plc:123/app.bsky.feed.post/xyz',
      profileHandle: 'technews.bsky.social',
      channelOrSubreddit: 'bluesky',
      title: 'Nvidia announces new AI inference chip architecture',
      url: 'https://www.news.example.com/nvidia-chip?ref=bluesky',
      publishedAt: '2026-12-08T01:05:00Z',
      score: 120,
    });

    assert.equal(first.action, 'created_canonical');
    assert.equal(second.action, 'merged_sighting');
    assert.equal(first.canonicalId, second.canonicalId);
    assert.equal(registry.getAllStories().length, 1);
    assert.equal(second.story.sightings.length, 2);
    assert.deepEqual(second.story.platformsSeen, ['reddit', 'bluesky']);
  });
});
