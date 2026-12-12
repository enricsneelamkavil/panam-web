import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const scanner = fileURLToPath(new URL('./scan-secrets.mjs', import.meta.url));
const tempDirs = new Set();
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'panam-secret-scan-'));
  tempDirs.add(root);
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts/scan-secrets.mjs'), readFileSync(scanner));
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}
function run(root, ...args) {
  return spawnSync(process.execPath, ['scripts/scan-secrets.mjs', ...args], { cwd: root, encoding: 'utf8' });
}
test.after(() => { for (const path of tempDirs) rmSync(path, { recursive: true, force: true }); });

test('staged private environment file is blocked without displaying contents', (t) => {
  const root = fixture();
  t.after(() => { tempDirs.delete(root); rmSync(root, { recursive: true, force: true }); });
  const secret = 'synthetic-private-value-not-for-output';
  writeFileSync(join(root, '.env.production'), `PRIVATE_VALUE=${secret}\n`);
  execFileSync('git', ['add', '-f', '.env.production'], { cwd: root });
  const result = run(root, '--staged');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /\.env\.production: private-credential-file/);
  assert.equal(result.stdout.includes(secret), false);
});

test('staged deletions are ignored and remaining index blobs are scanned', (t) => {
  const root = fixture();
  t.after(() => { tempDirs.delete(root); rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, 'removed.txt'), 'synthetic file');
  execFileSync('git', ['add', 'removed.txt'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'Fixture'], { cwd: root });
  execFileSync('git', ['rm', 'removed.txt'], { cwd: root });
  writeFileSync(join(root, 'kept.txt'), 'synthetic content');
  execFileSync('git', ['add', 'kept.txt'], { cwd: root });
  const result = run(root, '--staged');
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /1 file\(s\)/);
});

test('tracked source finds credential classes while preserving only safe locations/categories', (t) => {
  const root = fixture();
  t.after(() => { tempDirs.delete(root); rmSync(root, { recursive: true, force: true }); });
  const values = {
    database: 'synthetic-db-password-value',
    recovery: 'SyntheticRecoveryHmacKeyValue0123456789ABCDEFG',
    vault: 'synthetic-vault-key-value-0123456789abcdef',
    oauth: ['GOC', 'SPX-', 'SyntheticOAuthClientSecretValue0123456789'].join(''),
    objectStore: 'SyntheticObjectStorageSecretValue0123456789',
  };
  writeFileSync(join(root, 'sample.ts'), [
    `${['DATA', 'BASE_URL='].join('')}${['post', 'gresql://'].join('')}operator:${values.database}@localhost/panam_test`,
    `${['RECOVERY', '_HMAC_KEY='].join('')}${values.recovery}`,
    `${['VAULT', '_KEYS_JSON='].join('')}{"old":"${values.vault}"}`,
    `${['OAUTH_CLIENT', '_SECRET='].join('')}${values.oauth}`,
    `${['S3_SECRET', '_ACCESS_KEY='].join('')}${values.objectStore}`,
  ].join('\n'));
  execFileSync('git', ['add', 'sample.ts'], { cwd: root });
  const result = run(root, '--tracked');
  assert.notEqual(result.status, 0);
  for (const value of Object.values(values)) assert.equal(result.stdout.includes(value), false);
  assert.match(result.stdout, /database-credential/);
  assert.match(result.stdout, /recovery-hmac-key/);
  assert.match(result.stdout, /vault-keyring/);
  assert.match(result.stdout, /google-oauth-secret/);
  assert.match(result.stdout, /secret-assignment/);
});

test('explicit static export scan detects embedded secrets, while public template values pass', (t) => {
  const root = fixture();
  t.after(() => { tempDirs.delete(root); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, 'out'));
  writeFileSync(join(root, 'out/app.js'), `const token = "${['ya', '29.', 'syntheticRefreshTokenValue012345678901234567890'].join('')}";`);
  let result = run(root, '--export', 'out');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /oauth-refresh-token/);
  assert.equal(result.stdout.includes('syntheticRefreshTokenValue'), false);
  writeFileSync(join(root, 'out/app.js'), 'NEXT_PUBLIC_GOOGLE_CLIENT_ID=public-client-id.apps.googleusercontent.com');
  result = run(root, '--export', 'out');
  assert.equal(result.status, 0, result.stdout);
});

test('legitimate public environment template is not classified as private', (t) => {
  const root = fixture();
  t.after(() => { tempDirs.delete(root); rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, '.env.example'), 'NEXT_PUBLIC_GOOGLE_CLIENT_ID=replace-with-public-client-id\n');
  execFileSync('git', ['add', '.env.example'], { cwd: root });
  const result = run(root, '--staged');
  assert.equal(result.status, 0, result.stdout);
});
