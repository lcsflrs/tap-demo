import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

/** Cada suíte cria um banco exclusivo e o mantém para inspeção. */
export async function createSellerTestDatabase(
  adminUrl: string,
): Promise<string> {
  const name = 'tap_seller_' + randomUUID().replaceAll('-', '');
  const admin = new Client({ connectionString: adminUrl });
  try {
    await admin.connect();
    await admin.query('CREATE DATABASE "' + name + '"');
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = '/' + name;
  url.searchParams.set('schema', 'payment');
  const migration = Bun.spawnSync(
    ['bun', 'run', 'prisma', 'migrate', 'deploy'],
    {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: url.toString() },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  if (migration.exitCode !== 0)
    throw new Error(new TextDecoder().decode(migration.stderr));
  process.stdout.write('Seller test database retained: ' + name + '\n');
  return url.toString();
}
