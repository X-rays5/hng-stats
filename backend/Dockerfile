# syntax=docker/dockerfile:1.7

# Keep the builder toolchain aligned with CI (.github/workflows/ci.yml).
FROM rust:1.91-alpine AS builder
# Link dynamically against Alpine's libpq/musl runtime libraries (static libpq.a on Alpine is incomplete).
ENV RUSTFLAGS="-C target-feature=-crt-static"
ENV PROTOC=/usr/bin/protoc
RUN apk add --no-cache build-base musl-dev pkgconf libpq-dev protobuf-dev
WORKDIR /app

# Compile dependencies in a reusable layer using the real manifest/build script and a dummy entrypoint.
# Keeping manifest/version identical to the final build makes Cargo reuse dependency artifacts
# (manual dependency-layer caching; this project does not use cargo-chef).
COPY Cargo.toml Cargo.lock build.rs ./
COPY proto ./proto
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs && \
    cargo build --release --locked --bin hng-stats

# Only the application crate should rebuild when source/migrations/assets change.
COPY migrations ./migrations
COPY assets ./assets
COPY src ./src
RUN find src -type f -exec touch {} + && \
    cargo build --release --locked --bin hng-stats && \
    cp target/release/hng-stats /usr/local/bin/hng-stats

FROM alpine:3.25 AS runtime
# postgresql19-client provides pg_dump/pg_restore for backups; keep its major
# version aligned with the postgres:19-alpine server in docker-compose.yml.
RUN apk add --no-cache ca-certificates libpq libgcc postgresql19-client && \
    addgroup -S hng && adduser -S -G hng hng && \
    mkdir -p /backups && chown -R hng:hng /backups
COPY --from=builder /usr/local/bin/hng-stats /usr/local/bin/hng-stats
ENV TZ=UTC
EXPOSE 3000
USER hng
CMD ["/usr/local/bin/hng-stats"]
# `hng-stats healthcheck` probes /api/ready so DB outages mark the container
# unhealthy (main.rs run_healthcheck targets /api/ready).
HEALTHCHECK --interval=10s --timeout=5s --retries=6 --start-period=30s \
    CMD ["/usr/local/bin/hng-stats", "healthcheck"]
