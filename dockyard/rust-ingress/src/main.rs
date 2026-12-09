mod simhash;

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use rdkafka::producer::{FutureProducer, FutureRecord, Producer};
use rdkafka::ClientConfig;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{sync::Arc, time::Duration};

type HmacSha256 = Hmac<Sha256>;
const MAX_WIRE_BYTES: usize = 32 * 1024;

#[derive(Clone)]
struct AppState {
    webhook_secret: Option<String>,
    allow_insecure_dev: bool,
    producer: FutureProducer,
    topic: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MinimalWebhookPayload {
    source_id: String,
    profile_handle: String,
    channel_or_subreddit: Option<String>,
    title: String,
    text_excerpt: Option<String>,
    url: String,
    published_at: String,
    score: Option<i64>,
    idempotency_key: Option<String>,
    media_sha256: Option<String>,
    media_phash: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MinimalBusEvent {
    idempotency_key: String,
    platform: String,
    source_id: String,
    profile_handle: String,
    channel: String,
    canonical_url: String,
    content_blake3: String,
    simhash64_hex: String,
    title: String,
    text_excerpt: String,
    published_at: String,
    score: i64,
    media_sha256: Option<String>,
    media_phash: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IngestAck {
    accepted: bool,
    idempotency_key: String,
    content_blake3: String,
    simhash64: String,
    wire_bytes: usize,
}

fn verify_hmac(
    secret: Option<&str>,
    allow_insecure_dev: bool,
    headers: &HeaderMap,
    body: &[u8],
) -> bool {
    let Some(secret_val) = secret.filter(|s| !s.trim().is_empty()) else {
        return allow_insecure_dev;
    };
    let Some(sig_hdr) = headers
        .get("x-webhook-signature")
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let hex_sig = sig_hdr.strip_prefix("sha256=").unwrap_or(sig_hdr);
    let Ok(sig_bytes) = hex::decode(hex_sig) else {
        return false;
    };
    let Ok(mut mac) = HmacSha256::new_from_slice(secret_val.as_bytes()) else {
        return false;
    };
    mac.update(body);
    mac.verify_slice(&sig_bytes).is_ok()
}

fn bound_str(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

async fn ingest_webhook(
    State(state): State<Arc<AppState>>,
    Path(platform): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<IngestAck>, StatusCode> {
    if body.len() > MAX_WIRE_BYTES {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    if !verify_hmac(
        state.webhook_secret.as_deref(),
        state.allow_insecure_dev,
        &headers,
        &body,
    ) {
        return Err(StatusCode::UNAUTHORIZED);
    }

    let payload: MinimalWebhookPayload =
        serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;

    let clean_platform = platform.trim().to_ascii_lowercase();
    let source_id = bound_str(&payload.source_id, 128);
    let title = bound_str(&payload.title, 280);
    let canonical_url = simhash::strip_tracking_query(&bound_str(&payload.url, 1024));
    if source_id.is_empty()
        || title.is_empty()
        || !(canonical_url.starts_with("http://") || canonical_url.starts_with("https://"))
    {
        return Err(StatusCode::BAD_REQUEST);
    }

    let excerpt = bound_str(&payload.text_excerpt.unwrap_or_default(), 500);
    let combined = format!("{title} {excerpt}").to_lowercase();
    let simhash64 = simhash::compute_simhash64(&combined);
    let blake_hash = blake3::hash(combined.as_bytes()).to_hex();

    let header_idem = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|v| bound_str(v, 160));
    let idempotency_key = payload
        .idempotency_key
        .map(|v| bound_str(&v, 160))
        .filter(|v| !v.is_empty())
        .or(header_idem)
        .unwrap_or_else(|| format!("{clean_platform}:{source_id}"));

    let bus_event = MinimalBusEvent {
        idempotency_key: idempotency_key.clone(),
        platform: clean_platform.clone(),
        source_id,
        profile_handle: bound_str(&payload.profile_handle, 80),
        channel: bound_str(
            payload.channel_or_subreddit.as_deref().unwrap_or(&clean_platform),
            80,
        ),
        canonical_url,
        content_blake3: blake_hash.to_string(),
        simhash64_hex: format!("{simhash64:016x}"),
        title,
        text_excerpt: excerpt,
        published_at: bound_str(&payload.published_at, 40),
        score: payload.score.unwrap_or(0),
        media_sha256: payload.media_sha256.map(|s| bound_str(&s, 64)),
        media_phash: payload.media_phash.map(|s| bound_str(&s, 16)),
    };

    let serialized = serde_json::to_vec(&bus_event).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let wire_bytes = serialized.len();

    let record = FutureRecord::to(&state.topic)
        .key(&bus_event.idempotency_key)
        .payload(&serialized);

    state
        .producer
        .send(record, Duration::from_secs(2))
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?;

    Ok(Json(IngestAck {
        accepted: true,
        idempotency_key,
        content_blake3: bus_event.content_blake3,
        simhash64: bus_event.simhash64_hex,
        wire_bytes,
    }))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt::init();
    let brokers = std::env::var("REDPANDA_BROKERS").unwrap_or_else(|_| "localhost:9092".into());
    let topic = std::env::var("INGRESS_TOPIC").unwrap_or_else(|_| "social.raw.sightings".into());
    let webhook_secret = std::env::var("DOCKYARD_WEBHOOK_SECRET")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let allow_insecure_dev = std::env::var("DOCKYARD_ALLOW_INSECURE_DEV")
        .map(|v| v == "1")
        .unwrap_or(false);

    let producer: FutureProducer = ClientConfig::new()
        .set("bootstrap.servers", &brokers)
        .set("enable.idempotence", "true")
        .set("acks", "all")
        .set("linger.ms", "5")
        .set("compression.type", "lz4")
        .create()
        .expect("Redpanda producer init");

    let state = Arc::new(AppState {
        webhook_secret,
        allow_insecure_dev,
        producer: producer.clone(),
        topic,
    });

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/webhooks/ingest/{platform}", post(ingest_webhook))
        .layer(DefaultBodyLimit::max(MAX_WIRE_BYTES))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("0.0.0.0:8081")
        .await
        .expect("bind port 8081");
    tracing::info!("dockyard-rust-ingress listening on 0.0.0.0:8081");

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
            tracing::info!("shutting down ingress and flushing producer");
        })
        .await
        .unwrap();

    let _ = producer.flush(Duration::from_secs(5));
}
