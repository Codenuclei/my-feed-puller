FROM rust:1.85-bookworm AS builder
WORKDIR /app
COPY Cargo.toml ./
COPY src ./src
RUN cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates librdkafka1 && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/target/release/dockyard-rust-ingress /usr/local/bin/dockyard-rust-ingress
EXPOSE 8081
CMD ["dockyard-rust-ingress"]
