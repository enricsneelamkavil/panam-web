#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const args = process.argv.slice(2);
const mode = args[0];

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
}

function isPrivatePath(path) {
  const segments = path.split('/');
  const name = segments.at(-1) ?? '';
  if (/^\.env(?:\..+)?$/.test(name) && name !== '.env.example') return true;
  if (segments.some((segment) => /^\.(?:credentials|private-credentials|secret-backups|rotation-artifacts)$/.test(segment))) return true;
  return /(?:credential|secret|keyring|rotation-artifact|provider-config-export|oauth-token-export|recovery-hmac|object-storage-credentials|maintenance-auth)/i.test(name)
    && /\.(?:json|ya?ml|toml|txt|env|bak|backup|old|enc|key|pem)$/i.test(name)
    && !/(?:\.example|\.sample|\.template)$/i.test(name);
}

const secretPatterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  ['database-credential', /\bpostgres(?:ql)?:\/\/[^\s/:@]+:[^\s@]{8,}@(?:[^\s/]+)(?:\/[^\s?#]+)?/i],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['google-oauth-secret', /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/],
  ['vault-keyring', /\b(?:VAULT_KEYS_JSON|VAULT_KEYRING)\s*[:=]\s*["']?\s*\{[^\n]{24,}/i],
  ['recovery-hmac-key', /\b(?:RECOVERY_HMAC_KEY|PANAM_RECOVERY_HMAC_KEY)\s*[:=]\s*["']?[A-Za-z0-9+/_=-]{32,}/i],
  ['oauth-refresh-token', /\b(?:ya29\.[A-Za-z0-9_-]{30,}|1\/\/0[A-Za-z0-9_-]{30,})\b/],
  ['secret-assignment', /\b(?:CLIENT_SECRET|OAUTH_CLIENT_SECRET|DATABASE_URL|PANAM_DATABASE_URL|OBJECT_STORAGE_SECRET|S3_SECRET_ACCESS_KEY|MAINTENANCE_AUTH_SECRET)\s*[:=]\s*["']?([A-Za-z0-9+/_=-]{24,})/i],
];

function inspect(path, bytes) {
  if (bytes.length > MAX_FILE_BYTES) return [{ path, category: 'oversized-file-not-scanned' }];
  const text = bytes.toString('utf8');
  const hits = [];
  if (isPrivatePath(path)) hits.push({ path, category: 'private-credential-file' });
  for (const [category, pattern] of secretPatterns) {
    if (pattern.test(text)) hits.push({ path, category });
  }
  return hits;
}

function walk(root) {
  const files = [];
  for (const item of readdirSync(root)) {
    if (item === '.git' || item === 'node_modules' || item === '.next' || item === '.vercel') continue;
    const path = join(root, item);
    const info = statSync(path);
    if (info.isDirectory()) files.push(...walk(path));
    else if (info.isFile()) files.push(path);
  }
  return files;
}

let files;
let read;
if (mode === '--staged' && args.length === 1) {
  // Staged deletions have no index blob to scan.
  files = git('diff', '--cached', '--diff-filter=d', '--name-only', '-z').toString('utf8').split('\0').filter(Boolean);
  read = (path) => git('show', `:${path}`);
} else if (mode === '--tracked' && args.length === 1) {
  files = git('ls-files', '-z').toString('utf8').split('\0').filter(Boolean);
  read = (path) => readFileSync(path);
} else if (mode === '--export' && args.length === 2) {
  const root = resolve(args[1]);
  files = walk(root).map((path) => relative(process.cwd(), path));
  read = (path) => readFileSync(resolve(path));
} else {
  process.stderr.write('Usage: node scripts/scan-secrets.mjs --staged | --tracked | --export <directory>\n');
  process.exit(2);
}

const findings = [];
for (const path of files) {
  try { findings.push(...inspect(path, read(path))); }
  catch { findings.push({ path, category: 'unreadable-file' }); }
}
if (findings.length) {
  for (const finding of findings) process.stdout.write(`${finding.path}: ${finding.category}\n`);
  process.stdout.write(`Potential secrets detected in ${new Set(findings.map((item) => item.path)).size} file(s). Values are never displayed.\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Secret scan passed (${files.length} file(s)); no credential values were displayed.\n`);
}
