import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client';
import { ShopOfferPrismaCatalog } from './repositories/shop-offer-prisma.catalog';

/**
 * Prova a consulta do catálogo (US-22) contra o Postgres real, com a
 * migration e o seed demo de verdade: "outra loja" e "inativo" só se provam
 * no SQL. Gate local: roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `catalog_it_${process.pid}`;

let prisma: PrismaClient;
let pool: Pool;

function sqlFor(file: string): string {
  return readFileSync(join(__dirname, '../../prisma', file), 'utf8')
    .replaceAll('"inventory"', `"${SCHEMA}"`)
    .replace(
      /SET search_path TO inventory;/,
      `SET search_path TO "${SCHEMA}";`,
    );
}

async function runScript(sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(sql);
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL });
  // Todas as migrations: o seed também cria o estoque (US-29).
  const migrations = readdirSync(join(__dirname, '../../prisma/migrations'))
    .filter((dir) => /^\d+_/.test(dir))
    .sort();
  for (const dir of migrations) {
    await runScript(sqlFor(`migrations/${dir}/migration.sql`));
  }
  await runScript(sqlFor('seed/demo-catalog.sql'));
  prisma = new PrismaClient({
    adapter: new PrismaPg(pool, { schema: SCHEMA }),
  });
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await runScript(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await prisma.$disconnect();
  await pool.end();
});

describe.skipIf(!DATABASE_URL)('Catálogo (integração, Postgres)', () => {
  function catalog() {
    return new ShopOfferPrismaCatalog({ tx: prisma } as never);
  }

  it('devolve nome, preço e active das ofertas da loja', async () => {
    const offers = await catalog().findOffers(1, [
      'demo-brahma-350',
      'demo-inativo',
    ]);
    const byId = Object.fromEntries(offers.map((o) => [o.productId, o]));
    expect(byId['demo-brahma-350']).toEqual({
      productId: 'demo-brahma-350',
      name: 'Brahma Duplo Malte 350 ml',
      priceInCents: 550,
      active: true,
    });
    expect(byId['demo-inativo'].active).toBe(false);
  });

  it('produto de outra loja ou inexistente não aparece', async () => {
    const offers = await catalog().findOffers(1, ['demo-loja-2', 'nao-existe']);
    expect(offers).toEqual([]);
    const loja2 = await catalog().findOffers(2, ['demo-loja-2']);
    expect(loja2.map((o) => o.productId)).toEqual(['demo-loja-2']);
  });

  it('o seed é idempotente', async () => {
    await runScript(sqlFor('seed/demo-catalog.sql'));
    const offers = await catalog().findOffers(1, ['demo-brahma-350']);
    expect(offers).toHaveLength(1);
  });

  it('preço não positivo é recusado pelo banco', async () => {
    await expect(
      runScript(
        `INSERT INTO "${SCHEMA}"."ShopOffer" ("shopId","productId","priceInCents","updatedAt") VALUES (9,'demo-agua-500',0,now())`,
      ),
    ).rejects.toThrow(/ShopOffer_priceInCents_positive/);
  });
});
