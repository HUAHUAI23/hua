# 云端服务镜像。构建上下文是仓库根目录：
#   docker build -f cloud/deploy/Dockerfile --target api -t hua-cloud-api .
# 目标：api、gateway、worker、migrate。local 只用于本机 compose，含假渠道，不得发布。
ARG NODE_IMAGE=node:24.22.3-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ARG BUN_IMAGE=oven/bun:1.4.3-slim@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288

FROM ${NODE_IMAGE} AS dependencies
WORKDIR /src
RUN npm install --global pnpm@11.28.5
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches patches
COPY cloud/api/package.json cloud/api/
COPY cloud/gateway/package.json cloud/gateway/
COPY hua/packages/foundation/ids/package.json hua/packages/foundation/ids/
COPY packages/util/error/package.json packages/util/error/
COPY hua/packages/foundation/contracts/package.json hua/packages/foundation/contracts/
COPY hua/packages/provider-callers/provider-callers/package.json hua/packages/provider-callers/provider-callers/
COPY packages/util/brand/package.json packages/util/brand/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter @hua/cloud-api... --filter @hua/cloud-gateway...

FROM ${BUN_IMAGE} AS build
WORKDIR /src
COPY --from=dependencies /src .
COPY packages/util/error/src packages/util/error/src
COPY hua/packages/foundation/contracts/src hua/packages/foundation/contracts/src
COPY hua/packages/provider-callers/provider-callers/src hua/packages/provider-callers/provider-callers/src
COPY packages/util/brand/src packages/util/brand/src
COPY hua/packages/foundation/ids/src hua/packages/foundation/ids/src
# 工作区包按 package.json 的 exports 从 lib/ 解析。
RUN for package in packages/util/brand hua/packages/foundation/ids \
      packages/util/error hua/packages/foundation/contracts hua/packages/provider-callers/provider-callers; do \
      bun build "$package/src/index.ts" --outfile "$package/lib/index.js" --target=node --packages=external || exit 1; \
    done
COPY cloud/api/src cloud/api/src
COPY cloud/gateway/src cloud/gateway/src
COPY cloud/worker/src cloud/worker/src
# 每个入口打成一个文件，运行镜像不需要 node_modules。
RUN bun build --target=bun --root . --outdir /out \
      cloud/api/src/index.ts cloud/api/src/db/migrate.ts cloud/api/src/scripts/entitlement-keys.ts cloud/api/src/scripts/ops.ts \
      cloud/gateway/src/index.ts cloud/gateway/src/db/migrate.ts cloud/worker/src/index.ts \
      cloud/worker/src/check-config.ts

FROM ${BUN_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
ENTRYPOINT []
# 基础镜像自带的 bun 用户。写成数字，编排平台才能核对非 root。
USER 1000:1000

FROM runtime AS api
COPY --from=build /out/cloud/api/src/index.js cloud/api/src/index.js
EXPOSE 3100
HEALTHCHECK CMD ["bun", "-e", "process.exit((await fetch('http://127.0.0.1:' + (process.env.HUA_CLOUD_API_PORT ?? 3100) + '/health')).ok ? 0 : 1)"]
CMD ["bun", "cloud/api/src/index.js"]

FROM runtime AS gateway
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER 1000:1000
COPY --from=build /out/cloud/gateway/src/index.js cloud/gateway/src/index.js
EXPOSE 3101
HEALTHCHECK CMD ["bun", "-e", "process.exit((await fetch('http://127.0.0.1:' + (process.env.HUA_CLOUD_GATEWAY_PORT ?? 3101) + '/health')).ok ? 0 : 1)"]
CMD ["bun", "cloud/gateway/src/index.js"]

FROM runtime AS worker
COPY --from=build /out/cloud/worker/src/index.js cloud/worker/src/index.js
EXPOSE 3102
HEALTHCHECK CMD ["bun", "-e", "process.exit((await fetch('http://127.0.0.1:' + (process.env.HUA_CLOUD_WORKER_PORT ?? 3102) + '/health')).ok ? 0 : 1)"]
CMD ["bun", "cloud/worker/src/index.js"]

FROM runtime AS migrate
COPY --from=build /out/cloud/api/src/scripts/ops.js cloud/api/src/scripts/ops.js
COPY --from=build /out/cloud/api/src/db/migrate.js cloud/api/src/db/migrate.js
COPY --from=build /out/cloud/api/src/scripts/entitlement-keys.js cloud/api/src/scripts/entitlement-keys.js
COPY --from=build /out/cloud/gateway/src/db/migrate.js cloud/gateway/src/db/migrate.js
COPY --from=build /out/cloud/worker/src/check-config.js cloud/worker/src/check-config.js
COPY cloud/api/drizzle cloud/api/drizzle
COPY cloud/gateway/drizzle cloud/gateway/drizzle
CMD ["sh", "-c", "bun cloud/api/src/db/migrate.js && bun cloud/gateway/src/db/migrate.js"]

FROM build AS build-local
COPY cloud/api/test/alipay-fixture.ts cloud/api/test/alipay-fixture.ts
COPY cloud/gateway/local cloud/gateway/local
COPY cloud/gateway/test/output-fixture.ts cloud/gateway/test/
RUN bun build --target=bun --root . --outdir /out \
      cloud/gateway/local/api.ts cloud/gateway/local/fakes.ts cloud/gateway/local/seed.ts cloud/gateway/local/smoke.ts \
      cloud/gateway/local/reconcile.ts

FROM runtime AS local
COPY --from=build /out/cloud/api/src/scripts/ops.js ops.js
COPY --from=build-local /out/cloud/gateway/local .
COPY cloud/gateway/test/blue.mp4 .
