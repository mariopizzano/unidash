import { randomBytes } from 'node:crypto';
import { buildOtpauthUri, generateTotpSecret, hashPassword } from '../core/auth.js';

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (c: Buffer | string) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')));
    process.stdin.on('error', reject);
  });
}

function randomSecret(): string {
  return randomBytes(32).toString('base64url');
}

async function main(): Promise<void> {
  const mode = process.argv[2] ?? 'setup';
  const username = process.env.UNIDASH_AUTH_USER ?? 'admin';
  const password = process.env.UNIDASH_AUTH_PASSWORD ?? (await readStdin());
  if (!password || password.length < 8) {
    console.error('unidash auth: password must be at least 8 characters (stdin or UNIDASH_AUTH_PASSWORD)');
    process.exit(2);
  }
  const passwordHash = hashPassword(password);
  if (mode === 'hash') {
    console.log(`UNIDASH_AUTH_PASSWORD_HASH=${passwordHash}`);
    return;
  }
  if (mode !== 'setup') {
    console.error('usage: auth [setup|hash]  (password on stdin or UNIDASH_AUTH_PASSWORD)');
    process.exit(2);
  }
  const totpSecret = generateTotpSecret();
  console.log(`UNIDASH_AUTH_USER=${username}`);
  console.log(`UNIDASH_AUTH_PASSWORD_HASH=${passwordHash}`);
  console.log(`UNIDASH_TOTP_SECRET=${totpSecret}`);
  console.log(`UNIDASH_SESSION_SECRET=${randomSecret()}`);
  console.error('');
  console.error('TOTP enrollment (add to your authenticator):');
  console.error(buildOtpauthUri('unidash', username, totpSecret));
  console.error(`Manual secret: ${totpSecret}`);
}

main().catch((e: unknown) => {
  console.error(`unidash auth: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
