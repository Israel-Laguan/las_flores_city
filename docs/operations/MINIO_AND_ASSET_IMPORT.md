# MinIO Persistent Storage Setup for Las Flores City

## Overview

This guide explains how to set up MinIO for persistent image storage that survives container restarts and provides backup protection.

## Problem Solved

- **Images were being lost** when running `podman down --volumes`
- **No backup system** for MinIO content
- **Complex recovery** when images disappeared

## Solution: Persistent MinIO with Automatic Backups

### Architecture

```
┌───────────────────────────────────────────────────────┐
│                   Local Filesystem                    │
├─────────────────┬─────────────────┬─────────────────┐
│  MinIO Data Dir  │  Backup Dir     │  Project Dir   │
│  ~/minio_data    │  ~/backups      │  ~/code/...    │
└─────────────────┴─────────────────┴─────────────────┘
                    ▲                         ▲
                    │                         │
                    │                         │
┌───────────────────────────────────────────────────────┐
│                     Podman Containers                 │
├─────────────────┬─────────────────┬─────────────────┐
│  MinIO Server   │  Las Flores     │  Other Services │
│  (Persistent)   │  Server         │                │
└─────────────────┴─────────────────┴─────────────────┘
```

## Setup Instructions

### 1. Set Up Persistent MinIO

```bash
cd /path/to/las_flores_city
MINIO_ROOT_USER=your_username MINIO_ROOT_PASSWORD=your_strong_password ./scripts/setup-persistent-minio.sh
```

This script will:
- Create a persistent MinIO container with volume mapping to `~/las_flores_minio_data`
- Set up automatic daily backups to `~/las_flores_minio_backups`
- Create backup/restore scripts in your home directory
- Configure cron for automatic backups

### 2. Upload Existing Images

```bash
cd /path/to/las_flores_city
MINIO_ACCESS_KEY=your_username MINIO_SECRET_KEY=your_strong_password ./scripts/upload-existing-images-to-minio.sh
```

This will upload all existing tile images and any other images found in the content directory.

### 3. Configure Las Flores Server

Update your `.env` file:

```env
MINIO_ENDPOINT=localhost  # or use the container IP
MINIO_PORT=9000
MINIO_ACCESS_KEY=<your_username>
MINIO_SECRET_KEY=<your_strong_password>
```

## Usage

### Access MinIO Console

- **URL**: `http://localhost:9001`
- **Username**: Set via `MINIO_ROOT_USER` environment variable
- **Password**: Set via `MINIO_ROOT_PASSWORD` environment variable

### Manual Backup

```bash
~/backup-minio.sh
```

### Manual Restore

```bash
~/restore-minio.sh
```

### List MinIO Contents

```bash
mc ls lasflores/las-flores
```

## Directory Structure

```
~
├── las_flores_minio_data/       # MinIO persistent storage (mounted to container)
│   └── .minio.sys/              # MinIO system files
│   └── las-flores/             # Your bucket
│       ├── tiles/              # Tile assets
│       │   ├── sidewalk/       # Sidewalk tiles
│       │   ├── runway/         # Runway tiles
│       │   └── ...             # Other tile types
│       ├── portrait/           # Character portraits
│       ├── backgrounds/        # Scene backgrounds
│       └── overlays/           # Overlay images
│
├── las_flores_minio_backups/   # Automatic backups
│   ├── minio_backup_20260722_143022.tar.gz
│   ├── minio_backup_20260723_020000.tar.gz
│   └── ...                     # Last 5 backups kept
│
└── code/las_flores_city/        # Your project
```

## Backup Strategy

### Automatic Backups
- **Frequency**: Daily at 2:00 AM
- **Retention**: Last 5 backups kept
- **Location**: `~/las_flores_minio_backups/`
- **Format**: Compressed tar.gz archives

### Manual Backups
Run anytime with:
```bash
~/backup-minio.sh
```

## Recovery Procedures

### Scenario 1: Container Restart (Normal)
```bash
podman restart las-flores-minio-persistent
```
Data persists because it's mounted to `~/las_flores_minio_data`

### Scenario 2: Accidental Container Removal
```bash
# Recreate container (data is safe in ~/las_flores_minio_data)
MINIO_ROOT_USER=<your_username> MINIO_ROOT_PASSWORD=<your_strong_password> ./scripts/setup-persistent-minio.sh
```

### Scenario 3: Data Corruption or Loss
```bash
# Restore from latest backup
~/restore-minio.sh

# Restart container
podman start las-flores-minio-persistent
```

### Scenario 4: Full System Recovery
1. Install Podman and MinIO
2. Run setup script: `./scripts/setup-persistent-minio.sh`
3. Copy backups from external storage to `~/las_flores_minio_backups/`
4. Restore: `~/restore-minio.sh`

## Asset Management Workflow

### Adding New Images

1. **Generate/Place images** in appropriate directories
2. **Upload to MinIO**:
   ```bash
   mc cp /path/to/image.png lasflores/las-flores/path/in/minio/
   ```
3. **Update YAML files** to reference MinIO paths

### Example: Adding a Character Portrait

```bash
# 1. Place image in content directory (temporary)
cp character_portrait.png /path/to/las_flores_city/content/characters/joe/assets/

# 2. Upload to MinIO
mc cp /path/to/las_flores_city/content/characters/joe/assets/character_portrait.png "lasflores/las-flores/portrait/character_portrait.png"

# 3. Update YAML (filename relative to content/characters/joe/assets/)
# content/characters/joe/char_joe.yaml
asset_paths:
  portrait: character_portrait.png
# Keep the local file in assets/ as staging; AssetPublishService uploads it and populates portrait_urls[].
```

## Maintenance

### Check MinIO Status
```bash
podman ps | grep minio
mc admin info lasflores
```

### Check Backup Status
```bash
ls -lah ~/las_flores_minio_backups/
```

### Clean Up Old Backups
```bash
# Keep only last 5 backups (already automated, but manual cleanup possible)
ls -t ~/las_flores_minio_backups/minio_backup_*.tar.gz | tail -n +6 | xargs rm -f
```

## Troubleshooting

### MinIO Container Won't Start
```bash
# Check logs
podman logs las-flores-minio-persistent

# Check port conflicts
podman ps -a
netstat -tuln | grep 9000
```

### Can't Connect to MinIO
```bash
# Check if container is running
podman ps

# Check network
podman network inspect las-flores-net

# Try accessing via IP
MINIO_IP=$(podman inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' las-flores-minio-persistent)
echo "Try: http://$MINIO_IP:9000"
```

### Backups Not Working
```bash
# Check cron jobs
crontab -l

# Test backup manually
~/backup-minio.sh

# Check cron logs
grep CRON /var/log/syslog
```

## Security Considerations

### Change Default Credentials
Edit the setup script and change:
```bash
MINIO_ROOT_USER=your_username
MINIO_ROOT_PASSWORD=your_strong_password
```

### Restrict Access
- Use firewall rules to limit access to MinIO ports
- Consider using Podman's `--userns=keep-id` for better permission management
- For production, use TLS and proper authentication

## Migration from Old Setup

If you have an existing MinIO setup:

1. **Backup old data**:
   ```bash
   podman cp old-minio-container:/data ~/old_minio_backup
   ```

2. **Set up new persistent MinIO** (as described above)

3. **Restore data**:
   ```bash
   cp -r ~/old_minio_backup/* ~/las_flores_minio_data/
   podman restart las-flores-minio-persistent
   ```

## Best Practices

1. **Regularly test restores** - Don't wait for an emergency to find out backups don't work
2. **Monitor disk space** - MinIO data and backups can grow large
3. **Document your setup** - Keep this file updated with any customizations
4. **Consider external backups** - Copy backups to cloud storage or external drives
5. **Use meaningful bucket structure** - Organize assets logically (tiles/, portraits/, etc.)

## Alternative: Local Directory with Symlinks

If you prefer not to use MinIO during development:

```bash
# Create a local assets directory
mkdir -p ~/las_flores_assets

# Create symlinks to use local assets during development
ln -s ~/las_flores_assets/tiles ~/code/las_flores_city/content/lore/shared/tiles/assets
# (content/**/assets/ is already gitignored)
```

Then use the existing backup scripts to periodically back up this directory.

## Conclusion

This persistent MinIO setup provides:
- ✅ **Data persistence** across container restarts
- ✅ **Automatic backups** with retention policy
- ✅ **Easy recovery** from accidents
- ✅ **Local storage** without git pollution
- ✅ **Scalable** for production use

The system is designed to be robust yet simple, ensuring your valuable image assets are protected while keeping them out of git history.

> **Note:** Upstream `minio/minio` was archived; Podman/Compose setups now use PGSTY Silo (`docker.io/pgsty/silo`), which is S3/MinIO-API compatible.

---

## Asset Import Guide

This guide explains how to import your existing locally-generated drafts into the asset management system so they appear in the admin UI at `/assets`.

## Overview

You have 145 draft images already generated in:
```text
content/<type>/<slug>/assets/
```

These are organized per entity (characters, locations, scenes, etc.) and live alongside each entity's YAML and `.prompt.md` files.

To use these assets in the admin UI and create variations, you need to:
1. Import them into MinIO (object storage)
2. Register them in PostgreSQL database
3. View and manage them in the admin UI at `/assets`

## Quick Start

### Method 1: Using Admin UI (Recommended)

1. **Start your stack**:
   ```bash
   ./start-stack.sh
   ```

2. **Open admin UI**: Visit http://localhost:3002/assets

3. **Bulk import all drafts**:
   - In the catalog view, click the blue button: **"📁 Import All Local Drafts"**
   - This will import all 51 assets with their variants (~145 images)
   - Wait for confirmation alert

4. **Or import per-asset**:
   - Select a specific asset (e.g., "tile_street")
   - In the generator view, click: **"Import Local Drafts"**
   - This imports only the drafts for that specific asset

5. **View imported assets**:
   - After import, you'll see the imported base proposals in Step 1 (`asset_bases`); `asset_variants` are not created by the importer itself

6. **Create variations**:
   - Approve a base by clicking "Approve"
   - Then use "Generate Variant" or "Generate All Variants" in Step 2 to create i2i (image-to-image) `asset_variants`

### Method 2: Using API Directly

Import routes run on the authenticated **intake-worker** at port `3001` (obtain an admin JWT token first via `/auth/login`).

> **Note:** `collectDraftsFolders` scans only the top-level `PROMPT_ROOT` when `?all=true` is used. For nested `content/<type>/<slug>/` folders, pass `?prompt_rel=<type>/<slug>/<slug>` per entity.

#### Import drafts for a specific entity:
```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3001/assets/import-drafts?prompt_rel=characters/rafaela/rafaela"
```

#### Import single image as base:
Stage the file inside that prompt's `drafts/` directory first, then pass its filename/path relative to `drafts/`:
```bash
curl -X POST "http://localhost:3001/assets/import-base" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"prompt_rel": "custom/my_asset", "file_path": "image.png"}'
```

## API Endpoints

> **Legacy Route Note:** `/assets/import-drafts` is currently implemented as a `GET` handler even though it writes to MinIO and Postgres; treat it as a mutating operation.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/assets/import-drafts?all=true` | Import drafts from top-level `PROMPT_ROOT` |
| GET | `/assets/import-drafts?prompt_rel=...` | Import drafts for specific asset |
| POST | `/assets/import-base` | Import single image from `drafts/` as base |
| DELETE | `/assets/imported-drafts?all=true` | Delete all imported drafts |
| DELETE | `/assets/imported-drafts?prompt_rel=...` | Delete imported drafts for asset |

## Workflow Example

### 1. Import existing drafts
```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" "http://localhost:3001/assets/import-drafts?prompt_rel=characters/rafaela/rafaela"
```

### 2. View in admin UI
- Go to http://localhost:3002/assets
- Select an asset category (e.g., "🗺️ Isometric Map")
- Click on an asset (e.g., "tile_street")
- You should see 3 bases (base, night_variant, wet_rainy_variant) already imported

### 3. Approve a base
- Click "Approve" on the best base image
- It will be marked as "✓ Chosen"

### 4. Generate variants (i2i)
- With a base approved, Step 2 becomes available
- Click "Generate Variant" to create a custom variation
- Or click "Generate All Variants" to create all variants defined in the prompt file
- Variants will appear below and can be published

### 5. Publish to final location
- Click "Publish Base" or "Publish" on a variant
- This copies the image to the final MinIO path (e.g., `las-flores/tiles/tile_street.png`)
- The URL will be shown in an alert

## Folder Structure

Your drafts are organized as:
```
content/
├── characters/<slug>/
│   └── assets/
│       ├── <slug>__default.png
│       ├── <slug>__<timestamp>.png
│       └── ...
├── locations/<slug>/
│   └── assets/
│       └── ...
├── scenes/<slug>/
│   └── assets/
│       └── ...
└── ...
```

Drafts are stored **flat** inside each entity's `assets/` folder (no sub-folders). The active file is selected by the `asset_paths.<field>` field in the entity YAML.

## File Naming Convention

Draft files follow this naming pattern:
```
<asset_name>__<variant_name>.png
```

Examples:
- `tile_street__base.png` - Base variant
- `tile_street__night_variant.png` - Night variant
- `bg_puerto_noche__base.jpg` - Background base (JPG)
- `portrait_alex__base.png` - Portrait (PNG with transparency)

## MinIO Paths After Import

After import, images are stored in MinIO at:
```
s3://las-flores/drafts/bases/<prompt_rel>_<index>.png
s3://las-flores/drafts/variants/<prompt_rel>_<variant_name>.png
```

After publishing, they move to final paths like:
```
s3://las-flores/tiles/tile_street.png
s3://las-flores/overlays/lm_palacio_municipal.png
s3://las-flores/backgrounds/bg_puerto_noche.jpg
s3://las-flores/portraits/portrait_alex.png
s3://las-flores/phone/app_mapa.png
```

## Database Schema

### asset_bases table
- `id` - UUID
- `prompt_rel` - Relative path to prompt file (e.g., "isometric-map/assets/tile_street")
- `proposal_index` - Index of this base proposal (0 for first)
- `image_path` - S3 path to image in MinIO
- `seed` - Random seed used for generation
- `chosen` - Boolean, true if this is the approved base
- `asset_type` - Type from prompt (tile, overlay, background, portrait, etc.)
- `prompt_text` - The prompt used
- `negative_prompt` - The negative prompt
- `width`, `height` - Dimensions
- `final_path` - Final published path (null if not published)

### asset_variants table
- `id` - UUID
- `base_id` - Foreign key to asset_bases
- `variant_name` - Name of variant (e.g., "night_variant")
- `image_path` - S3 path to variant image
- `i2i_strength` - Strength for image-to-image generation
- `prompt_text` - Variant prompt
- `negative_prompt` - Variant negative prompt
- `width`, `height` - Dimensions
- `final_path` - Final published path

## Troubleshooting

> **Note:** This guide references the pre-colocation location of the old UI-concepts assets. Those assets now live in `content/<type>/<slug>/assets/`; the import endpoint still reads from `PROMPT_ROOT` and supports the new per-folder layout.

### "No drafts folders found"
- Make sure the stack is running
- Check that `PROMPT_ROOT` environment variable is set correctly
- Default is `content` resolved relative to the server's cwd (e.g. from `server/` use `../content` to reach the repo root `content/`)

### Images not appearing after import
- Check the server logs for import errors
- Verify MinIO is running and accessible
- Check PostgreSQL connection

### 404 on import endpoints
- Make sure you're using the intake-worker URL (http://localhost:3001) and passing an admin `Authorization: Bearer` token

### "Asset file not found" warnings during `schema:migrate` / `validate`
- Entity `assets/` folders and `*.png` binaries are **gitignored** (see `.gitignore`: `*.png` and `content/**/assets/`). They are local-only working files and are published to MinIO/CDN out of band, never committed to git.
- Because of this, CI (GitHub Actions) checks out the repo **without** any `__default.png` files. The `lorePathValidation` step logs a `Asset file not found: <slug>__default.png` **warning** for every location/character/etc., but this is non-fatal: `migrateContent` only fails on `filesFailed`/`errors` (not warnings), and `validateContent` only fails on `severity: 'error'` errors.
- These warnings are therefore **expected in CI and should be ignored there**. They disappear locally once you generate the image and place it at `content/<type>/<slug>/assets/<slug>__default.png` (matching the YAML `asset_paths.image`). Do **not** force-add binaries to git to silence them — that contradicts the `.gitignore` policy.
- If you need a fully clean local run, generate the missing assets locally; the warning is a local-authoring signal, not a CI gate.
- Check that `assetsImportRouter` is mounted in `server/src/routes/intakeRoutes.ts`

### Slow import
- Importing 145 images can take a few minutes
- Each image is uploaded to MinIO and registered in the database
- Be patient, check server logs for progress

## Configuration

The import uses the same MinIO and PostgreSQL configuration as the rest of the server:

```env
# PostgreSQL
DATABASE_URL=postgresql://las_flores:las_flores_dev_password@postgres-oltp:5432/las_flores

# MinIO
MINIO_ENDPOINT=minio
MINIO_PORT=9000
MINIO_ACCESS_KEY=minioadmin
MINIO_SECRET_KEY=minioadmin
MINIO_BUCKET=las-flores

# Prompt root (default)
PROMPT_ROOT=../content  # relative to server/ cwd; use absolute path for clarity
```

See `content/README.md` for the current per-folder layout and asset selection model.

## Files Modified

1. **server/src/routes/assets-import.ts** (NEW)
   - New route file with import endpoints

2. **server/src/routes/intakeRoutes.ts** (MODIFIED)
   - Added import for `assetsImportRouter`
   - Mounted at `/assets` on the intake-worker

3. **admin/src/app/assets/page.tsx** (MODIFIED)
   - Added "Import All Local Drafts" button in catalog view
   - Added "Import Local Drafts" button in generator view
   - Added importLocalDrafts function

## Next Steps

After importing and publishing assets:

1. **Update client code** to use the new asset URLs
2. **Test in game** to verify assets render correctly
3. **Iterate** on variants and regenerate as needed

See `content/README.md` for the current asset layout and selection model.
