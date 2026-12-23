# syntax=docker/dockerfile:1.7

FROM rust:1.91-alpine AS chef
# Link dynamically against Alpine's libpq/musl runtime libraries (static libpq.a on Alpine is incomplete).
ENV RUSTFLAGS="-C target-feature=-crt-static"
RUN apk add --no-cache build-base musl-dev pkgconf libpq-dev protobuf-dev
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    cargo install cargo-chef --locked
WORKDIR /app

FROM chef AS planner
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto ./proto
COPY migrations ./migrations
COPY src ./src
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
ENV PROTOC=/usr/bin/protoc
COPY --from=planner /app/recipe.json recipe.json
COPY proto ./proto
COPY migrations ./migrations
COPY build.rs Cargo.toml Cargo.lock ./
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,target=/app/target \
    cargo chef cook --release --locked --recipe-path recipe.json
# Restore the real manifest/build script after cargo-chef's dummy manifest.
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto ./proto
COPY src ./src
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked && \
    cp target/release/hng-stats /usr/local/bin/hng-stats

FROM alpine:latest AS runtime
RUN apk add --no-cache ca-certificates libpq libgcc postgresql-client && \
    addgroup -S hng && adduser -S -G hng hng && \
    mkdir -p /backups && chown -R hng:hng /backups
COPY --from=builder /usr/local/bin/hng-stats /usr/local/bin/hng-stats
ENV TZ=UTC
EXPOSE 3000
USER hng
CMD ["/usr/local/bin/hng-stats"]
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD ["/usr/local/bin/hng-stats", "healthcheck"]
