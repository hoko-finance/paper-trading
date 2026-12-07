# Images for docker-compose.yml: `server` runs api / engine / migrations,
# `web` publishes the built frontend into the shared web volume.
FROM oven/bun:1.4.4 AS deps
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts

FROM deps AS server
ENV NODE_ENV=production

FROM deps AS web-build
ARG VITE_PRIVY_APP_ID=
ENV VITE_PRIVY_APP_ID=${VITE_PRIVY_APP_ID}
RUN bun run --cwd apps/web build && test -s apps/web/dist/index.html

FROM alpine:3.22 AS web
RUN apk add --no-cache coreutils
COPY --from=web-build /app/apps/web/dist /dist
COPY docker/publish-web.sh /publish-web.sh
CMD ["/bin/sh", "/publish-web.sh"]
