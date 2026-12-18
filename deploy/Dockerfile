# The web version of Voices for a server: the interface, the server that runs it, FFmpeg.
# The speech engine and models (1.5 GB) are installed once into /data, not here.
# The interface is the same on every processor, so it is built on the builder's own: a
# multi-platform build (the release workflow's) then only emulates the stage below.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS interface
WORKDIR /app
COPY package.json package-lock.json ./
# Only the interface is built here; Electron and other install scripts aren't needed.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
RUN npm run build:hosted

FROM node:22-bookworm-slim
# curl: the speech engine downloads its models with it. tini: passes on stop signals.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg tini \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir /data && chown node:node /data
WORKDIR /app
COPY package.json ./
COPY electron ./electron
COPY server ./server
COPY --from=interface /app/dist-hosted ./dist-hosted
# HOME is on the volume, so an agent installed and signed in there stays.
ENV NODE_ENV=production VOICES_DATA=/data VOICES_TRUST_PROXY=1 HOST=0.0.0.0 PORT=8080 HOME=/data/home
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "server/main.cjs"]
