FROM node:20-alpine

WORKDIR /app

# Copy package files from project root
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY shared/package.json ./shared/package.json
COPY infra/package.json ./infra/package.json
# api/* are npm workspaces the server imports at runtime (content upsert/validate use
# @las-flores/api-contracts) and at compile time (Pg adapters). Manifests first so the
# install links them into node_modules.
COPY api/contracts/package.json ./api/contracts/package.json
COPY api/planning/package.json ./api/planning/package.json
COPY api/runtime/package.json ./api/runtime/package.json
COPY db/package.json ./db/package.json
COPY client/package.json ./client/package.json
COPY admin/package.json ./admin/package.json

# Install from the lockfile: a lockfile-less `npm install` crashes npm 10.8.2's
# arborist ("reading 'edgesOut'") resolving vitest 5's optional peer chain.
RUN npm ci

# Copy source files
COPY .eslintrc.json ./.eslintrc.json
COPY tsconfig.json ./tsconfig.json
COPY client ./client
COPY admin ./admin
COPY server ./server
COPY shared ./shared
COPY infra ./infra
COPY api ./api
COPY db ./db
COPY docs ./docs
# Content directory holds the world lore markdown (content/lore/), entity YAML
# files, and staged assets needed by the server in production (content migration,
# admin lore endpoints, asset publishing). In dev, docker-compose bind-mounts
# ./content over this; in production the baked-in copy is the sole source.
COPY content ./content

# Build workspaces
# api/contracts first: planning and runtime build against its dist.
RUN npm run build --workspace=shared && npm run build --workspace=infra \
 && npm run build --workspace=api/contracts && npm run build --workspace=api/planning \
 && npm run build --workspace=api/runtime && npm run build --workspace=db \
 && npm run build --workspace=server

# EXPOSE 3000 = game-server (slim), 3001 = intake-worker (admin + AI + content).
# The same image runs both processes; docker-compose selects the entrypoint via
# `command:`. See docs/architecture/RUNTIME_AND_INTAKE.md.
EXPOSE 3000 3001

# Default entrypoint is the slim game-server. The intake-worker is started with
# `npm run start:intake --workspace=server` (see docker-compose.prod.yml).
CMD ["npm", "run", "dev", "--workspace=server"]
