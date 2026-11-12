# Pay&Save API — production image (ECS Fargate).
#   docker build -t payandsave-api backend
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production \
    LOG_FORMAT=json \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node db/migrations ./db/migrations
COPY --chown=node:node scripts/migrate.mjs ./scripts/migrate.mjs
# Amazon RDS certificate authorities, so the database connection is verified (sslmode=verify-full).
ADD --chown=node:node https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/rds-ca.pem
ENV NODE_EXTRA_CA_CERTS=/app/rds-ca.pem
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
# On ECS the database arrives as separate secret fields; build the URL from them.
# Then expand-only migrations (advisory-locked), then the API.
CMD ["sh", "-c", "if [ -z \"$DATABASE_URL\" ] && [ -n \"$DB_HOST\" ]; then export DATABASE_URL=\"postgresql://$DB_USER:$DB_PASSWORD@$DB_HOST:$DB_PORT/$DB_NAME?sslmode=verify-full\"; fi; node scripts/migrate.mjs && exec node dist/main"]
