//! Zero-allocation-friendly 64-bit SimHash & URL canonicalizer
//! aligned with `src/shared/dockyard.ts`.

pub fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn is_stop_word(word: &str) -> bool {
    matches!(
        word,
        "a" | "an"
            | "and"
            | "are"
            | "as"
            | "at"
            | "be"
            | "by"
            | "for"
            | "from"
            | "has"
            | "in"
            | "is"
            | "it"
            | "of"
            | "on"
            | "or"
            | "that"
            | "the"
            | "to"
            | "today"
            | "was"
            | "with"
    )
}

pub fn compute_simhash64(text: &str) -> u64 {
    let mut weights = [0i32; 64];
    let mut token_count = 0usize;
    let mut fallback_tokens: Vec<String> = Vec::new();

    for raw in text.split(|c: char| !c.is_alphanumeric()) {
        if raw.chars().count() < 2 {
            continue;
        }
        let lower = raw.to_lowercase();
        if is_stop_word(&lower) {
            fallback_tokens.push(lower);
            continue;
        }
        token_count += 1;
        let h = fnv1a_64(lower.as_bytes());
        for (bit, slot) in weights.iter_mut().enumerate() {
            if ((h >> bit) & 1) == 1 {
                *slot += 1;
            } else {
                *slot -= 1;
            }
        }
    }

    if token_count == 0 {
        for tok in &fallback_tokens {
            token_count += 1;
            let h = fnv1a_64(tok.as_bytes());
            for (bit, slot) in weights.iter_mut().enumerate() {
                if ((h >> bit) & 1) == 1 {
                    *slot += 1;
                } else {
                    *slot -= 1;
                }
            }
        }
    }

    // Fallback for unspaced non-Latin (e.g. CJK) text: overlapping 2-char shingles
    if token_count == 0 {
        let chars: Vec<char> = text.trim().chars().filter(|c| !c.is_whitespace()).collect();
        for pair in chars.windows(2) {
            token_count += 1;
            let shingle: String = pair.iter().collect();
            let h = fnv1a_64(shingle.as_bytes());
            for (bit, slot) in weights.iter_mut().enumerate() {
                if ((h >> bit) & 1) == 1 {
                    *slot += 1;
                } else {
                    *slot -= 1;
                }
            }
        }
    }

    if token_count == 0 {
        return 0;
    }

    let mut out = 0u64;
    for (bit, &w) in weights.iter().enumerate() {
        if w > 0 {
            out |= 1u64 << bit;
        }
    }
    out
}

pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

pub fn strip_tracking_query(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    let without_fragment = trimmed.split('#').next().unwrap_or(trimmed);

    let (scheme_prefix, rest) = if let Some((scheme, after)) = without_fragment.split_once("://") {
        (format!("{}://", scheme.to_ascii_lowercase()), after)
    } else {
        (String::new(), without_fragment)
    };

    let (authority_and_path, query_opt) = match rest.split_once('?') {
        Some((bp, q)) => (bp, Some(q)),
        None => (rest, None),
    };

    let (host, path) = match authority_and_path.split_once('/') {
        Some((h, p)) => (h, format!("/{}", p.trim_end_matches('/'))),
        None => (authority_and_path, "/".to_string()),
    };
    let clean_host = host.to_ascii_lowercase();
    let clean_host = clean_host.strip_prefix("www.").unwrap_or(&clean_host);
    let normalized_path = if path.is_empty() { "/" } else { &path };
    let clean_base = format!("{scheme_prefix}{clean_host}{normalized_path}");

    let Some(query) = query_opt else {
        return clean_base;
    };

    let mut kept: Vec<&str> = query
        .split('&')
        .filter(|pair| {
            let key = pair.split('=').next().unwrap_or("").to_ascii_lowercase();
            !key.is_empty()
                && !matches!(
                    key.as_str(),
                    "utm_source"
                        | "utm_medium"
                        | "utm_campaign"
                        | "utm_term"
                        | "utm_content"
                        | "fbclid"
                        | "gclid"
                        | "igshid"
                        | "si"
                        | "ref"
                        | "ref_src"
                )
        })
        .collect();
    kept.sort_unstable();
    if kept.is_empty() {
        clean_base
    } else {
        format!("{clean_base}?{}", kept.join("&"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simhash_detects_near_duplicate_headlines() {
        let a = compute_simhash64("Nvidia announces new AI inference chip architecture");
        let b = compute_simhash64("Nvidia announces new AI inference chip architecture today");
        assert!(hamming_distance(a, b) <= 6);
    }

    #[test]
    fn simhash_handles_non_ascii_text() {
        let cjk = compute_simhash64("人工智能芯片架构发布");
        assert_ne!(cjk, 0);
    }

    #[test]
    fn url_canonicalizer_strips_tracking_params_and_normalizes_host() {
        let cleaned = strip_tracking_query(
            "https://www.News.Example.com/ai/?utm_source=x&t=45&id=7&fbclid=abc#section",
        );
        assert_eq!(cleaned, "https://news.example.com/ai?id=7&t=45");
    }
}
