import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

/** Cria um banco exclusivo para a suíte e o mantém para inspeção. */
export async function createPartnerTestDatabase(
  adminUrl: string,
  suite: 'p02' | 'step4' | 'step5',
): Promise<string> {
  const name = `tap_${suite}_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: adminUrl });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  process.stdout.write(`Partner test database retained: ${name}\n`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  url.searchParams.set('schema', 'partner');
  const migration = Bun.spawnSync(['bun', 'x', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url.toString() },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (migration.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(migration.stderr));
  }
  return url.toString();
}
