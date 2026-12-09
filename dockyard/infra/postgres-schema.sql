-- Write-heavy ingestion tables + Read-only curated canonical silos
-- Designed for Postgres Primary (writes) -> Streaming Async Read Replicas (reads).

CREATE TABLE IF NOT EXISTS monitored_sources (
    source_id       BIGSERIAL PRIMARY KEY,
    platform        TEXT NOT NULL,
    handle_or_sub   TEXT NOT NULL,
    webhook_secret  TEXT,
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    last_synced_at  TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (platform, handle_or_sub)
);

-- Persistent webhook idempotency store decoupled from time-partitioned sightings.
CREATE TABLE IF NOT EXISTS webhook_idempotency (
    idem_key      TEXT PRIMARY KEY,
    canonical_id  TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Curated Canonical Stories: ONE searchable copy per real story across all profiles/platforms.
CREATE TABLE IF NOT EXISTS canonical_stories (
    canonical_id        TEXT PRIMARY KEY,
    canonical_url       TEXT NOT NULL,
    content_blake3      CHAR(64) NOT NULL,
    simhash64           BIGINT NOT NULL,
    -- 4x16-bit SimHash pigeonhole bands to accelerate Hamming <= 3/6 lookups via B-Tree
    simhash_b0          INTEGER GENERATED ALWAYS AS (((simhash64 >> 48) & 65535)::INTEGER) STORED,
    simhash_b1          INTEGER GENERATED ALWAYS AS (((simhash64 >> 32) & 65535)::INTEGER) STORED,
    simhash_b2          INTEGER GENERATED ALWAYS AS (((simhash64 >> 16) & 65535)::INTEGER) STORED,
    simhash_b3          INTEGER GENERATED ALWAYS AS ((simhash64 & 65535)::INTEGER) STORED,
    primary_platform    TEXT NOT NULL,
    channel             TEXT NOT NULL,
    author_handle       TEXT NOT NULL,
    domain              TEXT NOT NULL,
    title               TEXT NOT NULL,
    text_excerpt        TEXT,
    slop_verdict        TEXT NOT NULL CHECK (slop_verdict IN ('NO', 'MAYBE', 'YES')),
    slop_score          REAL NOT NULL DEFAULT 0.0,
    ai_generated_warn   BOOLEAN NOT NULL DEFAULT FALSE,
    verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'pending_agent', 'quarantined_slop')),
    sightings_count     INTEGER NOT NULL DEFAULT 1,
    max_score           INTEGER NOT NULL DEFAULT 0,
    platforms_seen      TEXT[] NOT NULL,
    published_at        TIMESTAMPTZ NOT NULL,
    curated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    immutable_silo      BOOLEAN NOT NULL DEFAULT FALSE
);

-- Enforce immutability once a canonical story is sealed into a read-only silo.
CREATE OR REPLACE FUNCTION enforce_immutable_silo()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.immutable_silo = TRUE THEN
        RAISE EXCEPTION 'canonical_story % is sealed in an immutable read-only silo', OLD.canonical_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_canonical_immutable ON canonical_stories;
CREATE TRIGGER trg_canonical_immutable
    BEFORE UPDATE ON canonical_stories
    FOR EACH ROW EXECUTE FUNCTION enforce_immutable_silo();

-- Indexes for fast read-replica queries & deduplication lookups:
CREATE UNIQUE INDEX IF NOT EXISTS idx_canonical_blake3 ON canonical_stories (content_blake3);
CREATE INDEX IF NOT EXISTS idx_canonical_url_hash ON canonical_stories USING HASH (canonical_url);
CREATE INDEX IF NOT EXISTS idx_canonical_curated_feed
    ON canonical_stories (verification_status, published_at DESC)
    INCLUDE (title, domain, sightings_count, max_score, ai_generated_warn)
    WHERE slop_verdict <> 'YES';
CREATE INDEX IF NOT EXISTS idx_canonical_platforms_gin ON canonical_stories USING GIN (platforms_seen);
CREATE INDEX IF NOT EXISTS idx_canonical_simhash_b0 ON canonical_stories (simhash_b0);
CREATE INDEX IF NOT EXISTS idx_canonical_simhash_b1 ON canonical_stories (simhash_b1);
CREATE INDEX IF NOT EXISTS idx_canonical_simhash_b2 ON canonical_stories (simhash_b2);
CREATE INDEX IF NOT EXISTS idx_canonical_simhash_b3 ON canonical_stories (simhash_b3);

-- Write-heavy partitioned sightings log: no synchronous FK lock against canonical_stories.
CREATE TABLE IF NOT EXISTS raw_sightings (
    sighting_id     BIGSERIAL,
    canonical_id    TEXT NOT NULL,
    platform        TEXT NOT NULL,
    profile_handle  TEXT NOT NULL,
    source_post_id  TEXT NOT NULL,
    source_url      TEXT NOT NULL,
    score           INTEGER NOT NULL DEFAULT 0,
    seen_at         TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (seen_at, sighting_id)
) PARTITION BY RANGE (seen_at);

CREATE TABLE IF NOT EXISTS raw_sightings_default PARTITION OF raw_sightings DEFAULT;

CREATE INDEX IF NOT EXISTS idx_sightings_canonical
    ON raw_sightings (canonical_id, seen_at DESC);

-- Cloudinary Media Silos (deduplicated by SHA-256 and perceptual hash pHash).
CREATE TABLE IF NOT EXISTS media_silos (
    media_id              BIGSERIAL PRIMARY KEY,
    sha256                CHAR(64) NOT NULL UNIQUE,
    phash                 CHAR(16) NOT NULL,
    cloudinary_public_id  TEXT NOT NULL,
    cdn_url               TEXT NOT NULL,
    width                 INTEGER,
    height                INTEGER,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_phash ON media_silos (phash);

CREATE TABLE IF NOT EXISTS story_media (
    canonical_id  TEXT NOT NULL REFERENCES canonical_stories(canonical_id) ON DELETE CASCADE,
    media_id      BIGINT NOT NULL REFERENCES media_silos(media_id) ON DELETE CASCADE,
    PRIMARY KEY (canonical_id, media_id)
);

-- Wayback / Memento Temporal Archive Silo
CREATE TABLE IF NOT EXISTS wayback_snapshots (
    snapshot_id      BIGSERIAL PRIMARY KEY,
    canonical_id     TEXT NOT NULL REFERENCES canonical_stories(canonical_id) ON DELETE CASCADE,
    canonical_url    TEXT NOT NULL,
    memento_key      TEXT NOT NULL UNIQUE,
    warc_bucket_path TEXT NOT NULL,
    archived_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status           TEXT NOT NULL CHECK (status IN ('queued', 'archived', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_wayback_url_time
    ON wayback_snapshots (canonical_url, archived_at DESC);
