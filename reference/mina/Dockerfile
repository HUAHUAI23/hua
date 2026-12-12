# syntax=docker/dockerfile:1

ARG BUN_VERSION=1.4.3
ARG BUILDKIT_SBOM_SCAN_STAGE=deps

FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/editor/package.json packages/editor/package.json
COPY packages/i18n/package.json packages/i18n/package.json
COPY packages/typescript-config/package.json packages/typescript-config/package.json
COPY packages/ui/package.json packages/ui/package.json

RUN bun install --frozen-lockfile

FROM deps AS build
ARG TARGETARCH
ARG MINA_BUILD_BYTECODE=false
WORKDIR /app

COPY . .

ENV NODE_ENV=production
ENV VITE_API_BASE_URL=/

RUN bun run build \
  && bun run typecheck:binary \
  && case "$TARGETARCH" in \
       amd64) bun run compile:binary --target bun-linux-x64 ;; \
       arm64) bun run compile:binary --target bun-linux-arm64 ;; \
       *) echo "Unsupported target architecture: $TARGETARCH" >&2; exit 1 ;; \
     esac

FROM scratch AS binary
COPY --from=build /app/dist/mina-server /mina-server

FROM debian:bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV MINA_API_PORT=3000

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 10001 mina \
  && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /app --shell /usr/sbin/nologin mina

COPY --from=build --chmod=0555 /app/dist/mina-server /app/bin/mina-server

USER 10001:10001

EXPOSE 3000

STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/app/bin/mina-server", "--healthcheck"]
ENTRYPOINT ["/app/bin/mina-server"]
CMD ["serve"]
