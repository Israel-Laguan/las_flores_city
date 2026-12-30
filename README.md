# Las Flores 2077

A narrative-driven cyberpunk adventure game where players create their own character, explore a living city, and experience branching storylines through dialogue-driven missions.

## About

Las Flores 2077 is an immersive RPG set in a neon-lit cyberpunk city. Players create their own character and navigate the streets of Las Flores, encountering memorable NPCs—each with their own stories, motivations, and secrets. Through a real-time dialogue system, players make meaningful choices that shape their journey through the city's mysteries and factions.

### Gameplay

- **Character Creation**: Players create and customize their own protagonist with unique traits
- **City Exploration**: Navigate diverse locations across Las Flores, from neon-lit streets to hidden underground clubs
- **Dialogue Missions**: Engage with NPCs through branching conversation trees where choices matter
- **Time Management**: Balance your daily activities with a limited time-block system
- **Player Progression**: Track flags, relationships, and story advances across sessions

> Note: While NPCs like Alex have their own rich backstories and character arcs, players do not play AS Alex—they play as their own character who interacts with Alex and other NPCs throughout the city.

## Tech Stack

| Layer | Technology |
|-------|-------------|
| Game Client | Phaser.js 3 |
| API Server | Node.js + Express |
| Admin Panel | Next.js |
| Database (OLTP) | PostgreSQL 16 |
| Database (OLAP) | PostgreSQL 16 (analytics) |
| Caching | Redis 7 |
| Object Storage | MinIO (S3-compatible) |
| Content Format | YAML |

### Architecture

- **Content-Driven**: All game content (characters, dialogues, scenes, overlays) defined in YAML files and migrated to the database
- **Dual Database**: OLTP for real-time game state, OLAP for analytics and leaderboards
- **Layered Overlays**: Support for SFW/NSFW content overlays (e.g., Patreon supporter content)
- **Dialogue System**: Node-based conversation trees with conditions, effects, and time-block costs

## Quick Start

### Prerequisites

- Docker and Docker Compose OR Podman (with `uidmap`, `slirp4netns`)
- Node.js 18+ (for local development)
- Git

### Running with Docker Compose

```bash
git clone https://github.com/Israel-Laguan/las_flores_city.git
cd las_flores_city
docker-compose up -d
```

### Running with Podman

```bash
git clone https://github.com/Israel-Laguan/las_flores_city.git
cd las_flores_city

# Create network and volumes (one-time)
podman network create las-flores-net
podman volume create postgres-oltp-data
podman volume create postgres-olap-data
podman volume create redis-data
podman volume create minio-data

# Build and start
podman build -f server/Dockerfile -t las-flores-server .

# Start infrastructure services
podman run -d --name las-flores-postgres-oltp \
  --network las-flores-net -p 5434:5432 \
  -v postgres-oltp-data:/var/lib/postgresql/data \
  -e POSTGRES_DB=las_flores \
  -e POSTGRES_USER=las_flores \
  -e POSTGRES_PASSWORD=las_flores_dev_password \
  docker.io/library/postgres:16-alpine

podman run -d --name las-flores-postgres-olap \
  --network las-flores-net -p 5433:5432 \
  -v postgres-olap-data:/var/lib/postgresql/data \
  -e POSTGRES_DB=las_flores_analytics \
  -e POSTGRES_USER=las_flores_analytics \
  -e POSTGRES_PASSWORD=las_flores_analytics_dev_password \
  docker.io/library/postgres:16-alpine

podman run -d --name las-flores-redis \
  --network las-flores-net -p 6379:6379 \
  -v redis-data:/data \
  docker.io/library/redis:7-alpine

# Object storage. Was `minio/minio`: upstream archived the community edition
# and removed the public Docker Hub repo, so pulls now fail with
# `insufficient_scope`. PGSTY's Silo is a maintained MinIO-compatible fork —
# same S3 API, MINIO_* env vars, and it bundles `mc` (used by the healthcheck).
podman run -d --name las-flores-minio \
  --network las-flores-net -p 9000:9000 -p 9001:9001 \
  -v minio-data:/data \
  docker.io/pgsty/silo:RELEASE.2026-09-16T00-00-00Z@sha256:635197cb9f36d01bee221d34d1c7d7960f6a95c48b0b6c01d99cd13bdae51a46 server /data --console-address ":9001"

# Start server (uses container IPs for intra-network connectivity)
podman run -d --name las-flores-server \
  --network las-flores-net -p 3000:3000 \
  -v ./server/src:/app/server/src \
  -v ./shared:/app/shared \
  -v ./content:/app/content \
  -e DATABASE_URL=postgresql://las_flores:las_flores_dev_password@las-flores-postgres-oltp:5432/las_flores \
  -e ANALYTICS_DATABASE_URL=postgresql://las_flores_analytics:las_flores_analytics_dev_password@las-flores-postgres-olap:5432/las_flores_analytics \
  -e REDIS_URL=redis://las-flores-redis:6379 \
  -e MINIO_ENDPOINT=las-flores-minio \
  -e MINIO_PORT=9000 \
  -e MINIO_ACCESS_KEY=minioadmin \
  -e MINIO_SECRET_KEY=minioadmin \
  -e JWT_SECRET=your-jwt-secret-change-in-production \
  las-flores-server
```

The `start-stack.sh` launcher builds the images and uses `podman run -d` for
every long-lived service, then exits after its health and migration checks. The
containers continue running independently until explicitly stopped. When
finished, run:

```bash
podman rm -f \
  las-flores-postgres-oltp las-flores-postgres-olap \
  las-flores-redis las-flores-minio las-flores-neo4j \
  las-flores-server las-flores-intake-worker las-flores-admin || true
```

The trailing `|| true` (the same guard `start-stack.sh` applies) silently skips
containers that are not running, so the command exits 0 even when only a subset
was started.

This removes containers but preserves the named database and object-store
volumes. Commands using `podman run --rm` are foreground one-shot operations and
clean themselves up when they exit.

### Verify Setup

```bash
curl http://localhost:3000/health
```

Services started:
- **Server**: http://localhost:3000
- **PostgreSQL (OLTP)**: port 5434
- **PostgreSQL (OLAP)**: port 5433
- **Redis**: port 6379
- **MinIO**: ports 9000/9001

### Migrate Content

```bash
npm install
npm run migrate
```

This scans `/content`, validates YAML schemas, and upserts content into the database.

## Project Structure

```
las_flores_city/
├── client/              # Phaser.js game client
├── server/              # Node.js/Express API
├── admin/               # Next.js admin panel
├── api/                 # Scene-centric contracts, planning & runtime
├── shared/              # TypeScript interfaces
├── content/             # YAML content files
│   ├── characters/      # NPC definitions
│   ├── dialogues/       # Dialogue trees
│   ├── overlays/        # Content overlays
│   ├── scenes/          # Location definitions
│   └── missions/        # Mission/story content
├── docker-compose.yml
└── package.json
```

## Development

### User Accounts

The project defines four tiers of accounts, each with a specific purpose and environment scope.

| Tier | Role | Accounts | Credentials | Environments | Purpose |
|------|------|----------|-------------|--------------|---------|
| **Super Admin** | `admin` | 1 | Set via `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env` | Non-production only | Full access to admin panel |
| **Dev User** | `developer` | 1 | `dev@example.com` / from `seed_dev.sql` | Dev only (`NODE_ENV !== production`) | Elevated admin access for development |
| **Player** | `player` | 2 | `player1@example.com` / `player2@example.com` — password `PlayerPass123!` | All (not production) | Client gameplay testing |
| **Test User** | `player` | Dynamic | Created/destroyed by test fixtures | Dev/Test only | Automated integration tests |

#### 1. Super Admin

Created by `npm run seed:dev` (runs `src/database/seedAdmin.ts`). Credentials come from environment variables:

```bash
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=your-admin-password
ADMIN_USER_ID=00000000-0000-0000-0000-000000000001
```

The admin seed only runs when `NODE_ENV !== 'production'` and is idempotent (no-ops if the user already exists).

#### 2. Dev User

Seeded by `server/scripts/seed_dev.sql` (via `npm run migrate`). This user has the `admin` role, which grants elevated admin access for development:

- **Email**: `dev@example.com`
- **Username**: `devuser`
- **Password**: from the hardcoded bcrypt hash (used for local dev only)
- **Role**: `admin`

#### 3. Player Accounts

Seeded by `npm run seed:players` (runs `src/database/seedPlayers.ts` which reads `server/scripts/seed_players.sql`). Two permanent accounts for client-side testing:

| Account | Email | Username | Starting State | Location |
|---------|-------|----------|----------------|----------|
| Player 1 | `player1@example.com` | `player1` | Prologue, day 1, 48 TB, 100 credits | Welcome Center |
| Player 2 | `player2@example.com` | `player2` | Act 1, day 5, 36 TB, 120 credits, 10 gold | Central Plaza |

Credentials are injected via environment variables in non-production deployments. These seeds run automatically in dev via the docker-compose startup flow.

#### 4. Test Users

Created temporarily during integration test runs (e.g., `settings-profile-test@example.com`, `breakthrough-test@example.com`). They are cleaned up in `afterAll` hooks and should never be used for manual testing.

### Content Creation

1. Create YAML files in `/content` subdirectories
2. Follow schemas in `/shared/src/index.ts`
3. Validate: `npm run validate:content`
4. Migrate: `npm run migrate`

### Running Tests

```bash
# Run locally
npm run test --workspace=server
npm run test --workspace=client

# Run in Podman container
./scripts/run-tests-podman.sh server/tests/integration/assets.test.ts
./scripts/run-tests-podman.sh server/tests/
```

### Linting

```bash
npm run lint --workspace=server
npm run lint --workspace=client
```

### Dependencies

All npm dependencies are pinned with `~` (patch-only ranges) for reproducible builds. Dependabot groups patch/minor updates into weekly PRs. See **[docs/operations/DEPENDENCIES.md](docs/operations/DEPENDENCIES.md)** for the full policy, current pinned versions, and known issues.

### UI Style System

The project shares design tokens, theme variables, and reusable component classes through the `@las-flores/ui` workspace. Both `admin` and the game `client` consume it. See **[docs/architecture/UI_STYLE_SYSTEM.md](docs/architecture/UI_STYLE_SYSTEM.md)** for the contract, the available classes, the theme variable namespaces, and verification commands.

### Admin Architecture

The `admin/` Next.js panel is a 28-page App Router app that talks directly to the Express server (no API proxy). Pages fall into three archetypes — generic list, custom hook + sub-components, and multi-step orchestrator — and share primitives like `ContentListPage`, `ContentDetailPage`, `AdminNav`, and `Badge`. See **[docs/architecture/ADMIN_ARCHITECTURE.md](docs/architecture/ADMIN_ARCHITECTURE.md)** for the page inventory, the two `adminFetch` flavors, the auth flow, the conventions, and a recipe for adding a new CRUD page.

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Server health check |
| `/player/state` | GET | Get player state (authenticated) |
| `/player/move` | POST | Travel to a location |
| `/player/sleep` | POST | End the given day of the given run (`{ day, gameId }`) and pay rent |
| `/location/:id` | GET | Get location details |
| `/location/:id/dialogues` | GET | Get available dialogues |
| `/dialogue/:id` | GET | Get dialogue tree |
| `/dialogue/:id/choose` | POST | Make a dialogue choice |

## Time-Block System

The Time-Block (TB) system controls daily pacing:
- Players start with 12 TBs per day
- Actions cost 1-3 TBs based on complexity
- TBs refresh daily at midnight (server time)
- Costs shown before making choices

## Contributing

1. Create a feature branch
2. Make your changes
3. Run `npm run validate:content` if modifying content
4. Run `npm run lint` to check code style
5. Submit a pull request

## License

Proprietary. All rights reserved.