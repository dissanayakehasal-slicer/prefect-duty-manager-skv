# SV-PDMS

Sujatha Vidyalaya Prefect Duty Management System. The React application and API deploy together to Vercel; Neon PostgreSQL stores application data and Vercel Blob stores uploaded school logos.

## Requirements

- Node.js 22.19 or later for local development, tests, and data migration.
- A Vercel project, a Neon PostgreSQL database, and a Vercel Blob store.
- `psql`/`pg_dump` only for database setup and backups; the Neon SQL Editor can also apply the schema.

There are no default login credentials. Create the first Super Admin once during setup using credentials you choose.

## Deploy to Vercel

1. Import this project into Vercel and connect a Neon database and a Blob store to the project. Use Neon’s pooled connection string for `DATABASE_URL`.
2. Apply [`schema/postgres.sql`](./schema/postgres.sql) to the new Neon database using the Neon SQL Editor, or from PowerShell:

   ```powershell
   psql "$env:NEON_DIRECT_URL" -v ON_ERROR_STOP=1 -f .\schema\postgres.sql
   ```

3. Configure these Vercel environment variables for Production (and Preview if needed):
   - `DATABASE_URL`: Neon pooled PostgreSQL connection string.
   - `SETUP_TOKEN`: a unique, temporary, high-entropy secret for first-admin setup.
   - `BLOB_READ_WRITE_TOKEN`: supplied when the Vercel Blob store is connected. Uploaded logos are public images; never store private documents in this Blob store.
4. Deploy from the Vercel dashboard or run `npm run deploy` after linking the project with the Vercel CLI. The build settings and API function are defined in [`vercel.json`](./vercel.json).
5. Create the first Super Admin from PowerShell, replacing the URL and token with your values:

   ```powershell
   $origin = "https://your-project.vercel.app"
   $token = "the-temporary-setup-token"
   $body = @{ username = "school-admin"; password = "choose-a-unique-password-of-10-or-more-characters" } | ConvertTo-Json
   Invoke-RestMethod -Method Post -Uri "$origin/api/setup" -Headers @{ Origin = $origin; "x-setup-token" = $token } -ContentType "application/json" -Body $body
   ```

   Then remove `SETUP_TOKEN` from the Vercel project environment and redeploy. The setup endpoint is one-time. Keep the chosen username and password securely; the application does not create or expose default credentials.
6. Verify `https://your-project.vercel.app/api/health` reports a connected database. Sign in, then re-upload a custom school logo in Settings if you have one; the bundled logo is included by default.

The `.env.example` file lists local environment variable names. Do not commit `.env` files, database URLs, setup tokens, Blob tokens, or database exports.

### Apply schema updates to an existing Neon database

Before deploying schema updates to an existing database, apply these files in order in the Neon SQL Editor (or with `psql`):

1. [`schema/migrations/0001_remove_prefect_class_section.sql`](./schema/migrations/0001_remove_prefect_class_section.sql) permanently drops the prefect `class` and old prefect-to-section values.
2. [`schema/migrations/0002_prefect_sections.sql`](./schema/migrations/0002_prefect_sections.sql) adds an optional prefect-to-section link and section-head/co-head links to prefect records, using the existing ID column types. If legacy section-head name columns exist, a name is linked automatically only when it matches exactly one eligible prefect. Otherwise, select links in the Sections and Prefects screens or populate prefect sections using the Excel `section` column.
3. [`schema/migrations/0003_allocation_snapshot_versions.sql`](./schema/migrations/0003_allocation_snapshot_versions.sql) adds an ordering version to saved duty snapshots so edits to confirmed lists preserve older snapshots while making the newest export unambiguous.
4. [`schema/migrations/0004_allocation_names_and_purge_guard.sql`](./schema/migrations/0004_allocation_names_and_purge_guard.sql) adds optional duty-list names and enables audited permanent deletion while keeping ordinary snapshot updates/deletes blocked.
5. [`schema/migrations/0005_prefect_class.sql`](./schema/migrations/0005_prefect_class.sql) restores a free-text prefect class, copies any current linked section name into it, and removes prefect-to-section membership. Section Heads and Co-heads can be chosen from any active, available prefect.

For legacy SQLite/D1 databases, apply [`migrations/0009_prefect_class.sql`](./migrations/0009_prefect_class.sql) after the earlier migrations. It adds the class field, carries forward any current section name as a class value, and clears the old prefect-to-section links.

Prefect class is independent of venue sections; class matches are only used to prioritize automatic and manual duty assignment when the labels match. Venue sections remain optional and continue to group venues in lists and PDFs. Class values permanently removed by migration 0001 cannot be recovered automatically. Existing immutable audit and saved-duty history remains stored.

## Local development and checks

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

`npm run dev` starts `vercel dev` and requires a linked Vercel project or local environment values in `.env.local`; the Neon schema must already be applied. `npm run check:release` runs type-checking, tests, and the production build. `npm run deploy` runs those checks before invoking Vercel production deployment.

Tests use Node's local SQLite implementation for Worker route behavior and mocked PostgreSQL connections for adapter transactions. They do not connect to a real Neon database or Vercel account.

## Move existing Cloudflare D1 data to Neon

The migration script requires the current D1 schema, including the latest migrations, and a fresh Neon database with `schema/postgres.sql` already applied. It preserves users (including password hashes), school records, allocations, saved duty snapshots, change history, and audit history. Sessions and rate-limit attempts are intentionally not copied. The uploaded logo file is in Cloudflare R2, not D1; upload the original image again in Vercel Settings after migration.

1. Export the remote D1 database to a private location outside the project folder:

   ```powershell
   $export = Join-Path $HOME "sv-pdms-d1-export.sql"
   npx wrangler d1 export sv-pdms --remote --output $export
   ```

2. Set `DATABASE_URL` in the current PowerShell session to the Neon pooled connection string, then import:

   ```powershell
   node .\scripts\migrate-sqlite-to-neon.mjs $export
   Remove-Item Env:DATABASE_URL
   ```

   The importer refuses to write into a populated target database and runs in one transaction. Keep the export private: it contains school records, account password hashes, and audit history. Confirm record counts and sign-in on a staging deployment before switching users to the new site.

The importer also accepts a SQLite database file instead of a `.sql` export. Do not run both import methods against a database that already contains migrated records.

## Backup and recovery

Use Neon’s direct (unpooled) connection string in `NEON_DIRECT_URL` for PostgreSQL administration and backups. Create backups outside the project directory:

```powershell
pg_dump --format=custom --no-owner "$env:NEON_DIRECT_URL" --file "$HOME\sv-pdms-backup.dump"
```

Restore only into a **new, empty Neon database**; do not use `--clean` against a live database:

```powershell
pg_restore --exit-on-error --no-owner --no-acl --dbname "$env:RESTORE_DATABASE_URL" "$HOME\sv-pdms-backup.dump"
```

Also retain the original uploaded logo image separately. A database restore does not copy Vercel Blob objects; re-upload the image in Settings after restoring. Store database backups and connection strings securely, encrypted, and off-machine, and test recovery against an isolated database before relying on it.

## Features

- Backend-enforced Super Admin, Admin, Duty Editor, and Visitor roles.
- Self-service username changes with current-password verification; password changes remain separately protected.
- Prefect, venue, section, and settings management with input validation and append-only change history.
- Male/Female prefect data without class, with optional section membership; CSV/XLSX import with preview and duplicate checks, export, and downloadable templates. Automatic assignment prioritizes matching-section prefects, then higher grades and male prefects for equal grades. Independent venues remain supported.
- Named or unnamed duty lists with separate active/archived views, editable draft details, audited permanent deletion, tap-to-open list details, manual and automatic assignment previews, and confirmed snapshots. Permanent deletion removes assignments and saved snapshots but retains an immutable audit record; archiving retains all history. Section Head and Co-head selectors only offer active prefects at the highest grade within that section, ordered by grade; Grade 11 is allowed when it is the section's highest grade. Those leaders are reserved from venue assignments and appear separately in the PDF, with the role before their grade; existing conflicting assignments must be removed before confirmation.
- Full Head Board position titles in the interface and PDF, including “Deputy Head Prefect”.
- Undo, redo, and rewind previews; searchable saved duty lists and a read-only audit log.
- Sujatha Vidyalaya branding, bundled logo, optional uploaded logo, English PDF export, responsive interface, and light/dark themes.

## Legacy Cloudflare files

`wrangler.toml`, `migrations/`, `seed/`, and the existing `scripts/backup.ps1` / `scripts/restore.ps1` are retained for the former Cloudflare deployment and D1 data export. They are not used by Vercel deployments. Use the Neon procedures above for the Vercel-hosted application.

## Not verified against live services

No Vercel project, Neon credentials, or Blob store was available during development. Apply the schema and follow the deployment steps above, then verify setup, database connectivity, Blob uploads, and backup recovery in your own Vercel project before production use.
