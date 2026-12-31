FROM node:26-bookworm-slim AS native-base

ARG LIBREOFFICE_VERSION=4:7.4.7-1+deb12u14

RUN apt-get update \
    && apt-get install --no-install-recommends -y \
        ghostscript qpdf ffmpeg \
        libreoffice-writer-nogui=${LIBREOFFICE_VERSION} \
        libreoffice-calc-nogui=${LIBREOFFICE_VERSION} \
        libreoffice-impress-nogui=${LIBREOFFICE_VERSION} \
        fonts-liberation2 fonts-noto-core fonts-noto-cjk \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /usr/share/doc/* /usr/share/man/* /usr/share/info/* /tmp/*

FROM oven/bun:1.4.5 AS bun-binary

FROM native-base AS build

WORKDIR /app
COPY --from=bun-binary /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . ./
RUN bun run check && bun test && bun run build

FROM build AS production-dependencies
RUN bun install --frozen-lockfile --production

FROM native-base AS runtime

ENV HOST=0.0.0.0 \
    PORT=8080 \
    BODY_SIZE_LIMIT=104857600 \
    NODE_ENV=production

WORKDIR /app
COPY --from=build /app/build ./build
COPY --from=build /app/package.json ./package.json
COPY --from=production-dependencies /app/node_modules ./node_modules

RUN useradd --system --uid 10001 --no-create-home appuser
USER 10001:10001

CMD ["node", "build"]
