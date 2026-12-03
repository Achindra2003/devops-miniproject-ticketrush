# TicketRush image. One image, three commands:
#   node server.js         the web app + API          (Deployment)
#   node migrate.js        schema + seed data         (Helm hook Job, every install/upgrade)
#   node release-holds.js  put expired holds back      (CronJob, every minute)
# Build stamp (shown at /version and in the page footer), passed by the pipeline:
#   docker build --build-arg GIT_SHA=$(git rev-parse HEAD) --build-arg BUILD_NUMBER=7 --build-arg BUILT_BY=jenkins -t ticketrush .
FROM node:22-alpine

ARG APP_VERSION=1.0.0
ARG GIT_SHA=unknown
ARG BUILD_NUMBER=
ARG BUILT_BY=local

LABEL org.opencontainers.image.title="TicketRush" \
      org.opencontainers.image.source="https://github.com/Achindra2003/devops-miniproject-ticketrush" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.authors="Achindra Sharma <2547105>"

ENV NODE_ENV=production PORT=3000 \
    APP_VERSION=${APP_VERSION} GIT_SHA=${GIT_SHA} BUILD_NUMBER=${BUILD_NUMBER} BUILT_BY=${BUILT_BY}

WORKDIR /app
# Dependencies first: this layer is cached until package*.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY *.js ./
COPY public ./public

# Numeric UID so Kubernetes runAsNonRoot can verify it.
USER 1000
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.js"]
