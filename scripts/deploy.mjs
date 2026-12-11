import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { resolve } from 'node:path';
const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const text = JSON.stringify(config);
const cleaner = JSON.parse(readFileSync(new URL('../wrangler.materials-cleaner.jsonc',import.meta.url),'utf8'));
const materialBucket = config.r2_buckets?.find(b => b.binding === 'MATERIALS')?.bucket_name;
const databaseId = config.d1_databases?.find(b => b.binding === 'DB')?.database_id;
if (/REPLACE|replace-me|00000000-0000-0000-0000-000000000000/.test(text + JSON.stringify(cleaner)) || config.vars?.LOCAL_DEV_AUTH_BYPASS || !materialBucket || !databaseId || cleaner.r2_buckets?.find(b => b.binding === 'MATERIALS')?.bucket_name !== materialBucket || cleaner.d1_databases?.find(b => b.binding === 'DB')?.database_id !== databaseId) {
  console.error('Deployment refused: configure matching D1/R2 bindings for Pages and the cleanup Worker, replace all Access placeholders, and never deploy LOCAL_DEV_AUTH_BYPASS. See docs/TASK_MATERIALS.md.');
  process.exit(1);
}
const installed = JSON.parse(readFileSync('node_modules/wrangler/package.json','utf8'));
const executable = typeof installed.bin === 'string' ? installed.bin : installed.bin.wrangler;
if (!executable) { console.error('Wrangler CLI entry not found. Run npm ci.'); process.exit(1); }
const result = spawnSync(process.execPath,[resolve('node_modules/wrangler',executable),'pages','deploy','public','--project-name',config.name],{stdio:'inherit'});
if (result.error) { console.error(result.error.message); process.exit(1); }
process.exit(result.status || 0);
