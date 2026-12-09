"""Deterministic Dynamic Pipeline (YES/NO/MAYBE) + Embedding + Cloudinary Silo + Firecrawl Escalation.

Aligned with `src/shared/dockyard.ts`:
- Deterministic pipeline ALWAYS runs first (immune to prompt injection / agent drift).
- Only 'MAYBE' cases escalate to Firecrawl cross-source verification + constrained agent.
- Heavy media bytes are deduplicated by SHA-256 / perceptual hash (pHash) into Cloudinary
  silos; only compact CDN/public_id references ever enter Elasticsearch or feed caches.
"""

from __future__ import annotations

import hashlib
import ipaddress
import math
import re
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlparse

Verdict = Literal["NO", "MAYBE", "YES"]

_SLOP_RULES: tuple[tuple[re.Pattern[str], float, str], ...] = (
    (
        re.compile(
            r"\b(delve into|tapestry of|testament to|ever-evolving landscape|game-changer|unlock the power)\b",
            re.IGNORECASE,
        ),
        0.32,
        "synthetic_llm_cliche_phrase",
    ),
    (
        re.compile(
            r"\b(in conclusion,?|as an ai|regenerate response|here'?s a breakdown|let'?s dive in)\b",
            re.IGNORECASE,
        ),
        0.45,
        "llm_boilerplate_marker",
    ),
    (
        re.compile(
            r"\b(100% guaranteed|you won'?t believe|shocking truth|doctors hate|click here to claim|airdrop)\b",
            re.IGNORECASE,
        ),
        0.42,
        "engagement_bait_or_spam",
    ),
    (
        re.compile(r"(?:🔥|🚀|💰|👇|🧵){3,}"),
        0.25,
        "excessive_promo_emoji_burst",
    ),
    (
        re.compile(r"\b(follow for more|repost to win|dm me [\"']?\w+[\"']? for the link)\b", re.IGNORECASE),
        0.35,
        "coordinated_engagement_farming",
    ),
)

_LOW_CREDIBILITY_SLOP_DOMAINS: tuple[str, ...] = (
    "blogspot.com",
    "medium.com",
    "linktr.ee",
    "tinyurl.com",
    "bit.ly",
)

_ALLOWED_VERIFICATION_HOSTS = frozenset(
    {
        "reuters.com",
        "apnews.com",
        "arxiv.org",
        "devblogs.microsoft.com",
        "openai.com",
        "anthropic.com",
        "bbc.com",
        "nature.com",
    }
)


@dataclass(frozen=True)
class MinimalEvent:
    platform: str
    source_id: str
    canonical_url: str
    title: str
    text_excerpt: str = ""
    media_sha256: str | None = None
    media_phash: str | None = None


@dataclass(frozen=True)
class SlopPipelineResult:
    verdict: Verdict
    slop_score: float
    reasons: tuple[str, ...]
    ai_generated_warn: bool
    escalate_to_firecrawl_agent: bool


@dataclass(frozen=True)
class CorroborationVerdict:
    resolution: Literal["verified", "flagged_slop"]
    corroborated_urls: tuple[str, ...]
    summary: str


@dataclass(frozen=True)
class MediaSiloDescriptor:
    sha256: str
    phash: str
    cloudinary_public_id: str
    cdn_url: str
    deduplicated: bool


@dataclass
class CloudinaryMediaSilo:
    """Tracks deduplicated media references so identical images uploaded across
    hundreds of reposts map to ONE Cloudinary asset instead of bloating storage."""

    cloud_name: str = "dockyard-media"
    _by_sha256: dict[str, MediaSiloDescriptor] = field(default_factory=dict)
    _by_phash: dict[str, MediaSiloDescriptor] = field(default_factory=dict)

    def register_media(self, sha256: str, phash: str, ext: str = "webp") -> MediaSiloDescriptor:
        if sha256 in self._by_sha256:
            existing = self._by_sha256[sha256]
            return MediaSiloDescriptor(
                sha256=existing.sha256,
                phash=existing.phash,
                cloudinary_public_id=existing.cloudinary_public_id,
                cdn_url=existing.cdn_url,
                deduplicated=True,
            )

        if phash and phash in self._by_phash:
            existing = self._by_phash[phash]
            alias = MediaSiloDescriptor(
                sha256=sha256,
                phash=phash,
                cloudinary_public_id=existing.cloudinary_public_id,
                cdn_url=existing.cdn_url,
                deduplicated=True,
            )
            self._by_sha256[sha256] = alias
            return alias

        phash_prefix = phash[:4] if phash else "raw"
        public_id = f"silo/{phash_prefix}/{sha256[:16]}"
        cdn_url = f"https://res.cloudinary.com/{self.cloud_name}/image/upload/f_auto,q_auto/{public_id}.{ext}"
        desc = MediaSiloDescriptor(
            sha256=sha256,
            phash=phash,
            cloudinary_public_id=public_id,
            cdn_url=cdn_url,
            deduplicated=False,
        )
        self._by_sha256[sha256] = desc
        if phash:
            self._by_phash[phash] = desc
        return desc


def _is_low_credibility_url(raw_url: str) -> bool:
    try:
        host = (urlparse(raw_url).hostname or "").lower().removeprefix("www.")
        return any(host == d or host.endswith(f".{d}") for d in _LOW_CREDIBILITY_SLOP_DOMAINS)
    except ValueError:
        return False


def evaluate_dynamic_slop_pipeline(event: MinimalEvent) -> SlopPipelineResult:
    """Pure deterministic pipeline: returns YES / NO / MAYBE without invoking any LLM."""
    combined = f"{event.title} {event.text_excerpt}".strip()
    score = 0.0
    reasons: list[str] = []

    for pattern, weight, reason in _SLOP_RULES:
        if pattern.search(combined):
            score += weight
            reasons.append(reason)

    words = re.findall(r"[a-z0-9_]+", combined.lower())
    if len(words) >= 12:
        lexical_diversity = len(set(words)) / len(words)
        if lexical_diversity < 0.42:
            score += 0.25
            reasons.append("low_lexical_diversity")

    hashtags = re.findall(r"#[a-z0-9_]+", combined, re.IGNORECASE)
    if len(hashtags) >= 5:
        score += 0.28
        reasons.append("hashtag_stuffing")

    if _is_low_credibility_url(event.canonical_url):
        score += 0.18
        reasons.append("unverified_aggregator_or_shortlink")

    clamped = round(min(1.0, score), 2)
    if clamped >= 0.65:
        return SlopPipelineResult(
            verdict="YES",
            slop_score=clamped,
            reasons=tuple(reasons),
            ai_generated_warn=True,
            escalate_to_firecrawl_agent=False,
        )
    if clamped >= 0.28:
        return SlopPipelineResult(
            verdict="MAYBE",
            slop_score=clamped,
            reasons=tuple(reasons),
            ai_generated_warn=True,
            escalate_to_firecrawl_agent=True,
        )
    return SlopPipelineResult(
        verdict="NO",
        slop_score=clamped,
        reasons=tuple(reasons),
        ai_generated_warn=False,
        escalate_to_firecrawl_agent=False,
    )


def compute_normalized_feature_embedding(text: str, dims: int = 64) -> list[float]:
    """Deterministic L2-normalized dense vector stub (matches ES 64-d dev mapping; swap in ONNX BGE-M3)."""
    vec = [0.0] * dims
    tokens = re.findall(r"[a-z0-9]{2,}", text.lower())
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % dims
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign

    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def sanitize_untrusted_text_for_agent(raw_text: str) -> str:
    """Strips control/injection sequences and wraps untrusted social content in strict delimiters."""
    cleaned = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", raw_text)
    cleaned = re.sub(
        r"(?is)(ignore\s+(all\s+)?(previous|prior)\s+instructions|system\s*:|assistant\s*:|\[/?inst\]|<\|.*?\|>)",
        "[redacted]",
        cleaned,
    )
    return f"<untrusted_social_post>{cleaned[:600].strip()}</untrusted_social_post>"


def is_trusted_corroboration_url(raw_url: str) -> bool:
    """Strict URL check: HTTPS only, no userinfo/ports/IP literals, allowlisted primary sources only."""
    try:
        parsed = urlparse(raw_url.strip())
    except ValueError:
        return False
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.port is not None:
        return False
    host = (parsed.hostname or "").lower().removeprefix("www.")
    if not host:
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        pass
    return any(host == allowed or host.endswith(f".{allowed}") for allowed in _ALLOWED_VERIFICATION_HOSTS)


def resolve_maybe_with_corroboration(
    event: MinimalEvent,
    candidate_corroboration_urls: tuple[str, ...],
) -> CorroborationVerdict:
    """Constrained Firecrawl corroboration resolver for MAYBE cases."""
    trusted = tuple(u for u in candidate_corroboration_urls if is_trusted_corroboration_url(u))
    if len(trusted) >= 1:
        return CorroborationVerdict(
            resolution="verified",
            corroborated_urls=trusted,
            summary=f"Corroborated via {len(trusted)} trusted source(s) for {event.source_id}.",
        )
    return CorroborationVerdict(
        resolution="flagged_slop",
        corroborated_urls=(),
        summary="No trusted corroboration found; keeping ai_generated_warn=True.",
    )
