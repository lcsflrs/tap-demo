import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client';
import { ShopOfferPrismaCatalog } from './repositories/shop-offer-prisma.catalog';

/**
 * Prova a consulta do catálogo (US-22, US-30a) contra o Postgres real, com a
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
      name: 'Brahma Duplo Malte',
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

  it('catálogo da loja 1: só ofertas ativas, categorias em ordem e demos no fim (US-30a)', async () => {
    const entries = await catalog().listActiveOffers(1, 1000);
    const ids = entries.map((e) => e.productId);
    expect(entries).toHaveLength(41);
    expect(new Set(ids).size).toBe(41);
    expect(ids).not.toContain('demo-inativo');
    expect(ids).not.toContain('demo-loja-2');
    expect(entries[0]).toEqual({
      productId: 'demo-brahma-350',
      name: 'Brahma Duplo Malte',
      category: { id: 'cervejas', title: 'Cervejas' },
      dosage: '350 ml',
      containerType: 'Lata',
      priceInCents: 550,
    });
    const categoryOrder = [
      ...new Set(entries.map((e) => e.category?.id ?? null)),
    ];
    expect(categoryOrder).toEqual([
      'cervejas',
      'ice',
      'corote',
      'destilados',
      'energeticos',
      'refrigerantes',
      'gelo',
      'demo',
    ]);
    const byId = Object.fromEntries(entries.map((e) => [e.productId, e]));
    expect(byId['johnnie-walker-red-label-750'].priceInCents).toBe(12000);
    expect(byId['corote-baunilha-c-limao-500'].priceInCents).toBe(1200);
    expect(byId['gelo-maracuja-200'].containerType).toBe('Sachê');
    // Ordem curada do mock dentro da categoria, não alfabética.
    expect(ids.slice(0, 2)).toEqual(['demo-brahma-350', 'brahma-chopp-350']);
    // Toda oferta ativa tem estoque: a reserva da US-30b não falha por linha ausente.
    const stock = await prisma.stockItem.count({ where: { shopId: 1 } });
    expect(stock).toBe(41);
  });

  it('catálogo da loja 2 só tem a oferta dela', async () => {
    const entries = await catalog().listActiveOffers(2, 1000);
    expect(entries.map((e) => e.productId)).toEqual(['demo-loja-2']);
  });

  it('empate de posição desempata por id; sem categoria vem no fim; o limite corta na ordem', async () => {
    await runScript(`
      INSERT INTO "${SCHEMA}"."CatalogCategory" ("id","title","position") VALUES ('tie-b','B',50),('tie-a','A',50);
      INSERT INTO "${SCHEMA}"."CatalogProduct" ("id","name","categoryId") VALUES
        ('it-sem-cat','Aaa',NULL),('it-b','Zzz','tie-b'),('it-a2','Mmm','tie-a'),('it-a1','Mmm','tie-a');
      INSERT INTO "${SCHEMA}"."ShopOffer" ("shopId","productId","priceInCents","updatedAt") VALUES
        (9,'it-sem-cat',100,now()),(9,'it-b',100,now()),(9,'it-a2',100,now()),(9,'it-a1',100,now());
    `);
    const all = await catalog().listActiveOffers(9, 10);
    expect(all.map((e) => e.productId)).toEqual([
      'it-a1',
      'it-a2',
      'it-b',
      'it-sem-cat',
    ]);
    expect(all[3].category).toBeNull();
    const cut = await catalog().listActiveOffers(9, 2);
    expect(cut.map((e) => e.productId)).toEqual(['it-a1', 'it-a2']);
  });

  it('preço não positivo é recusado pelo banco', async () => {
    await expect(
      runScript(
        `INSERT INTO "${SCHEMA}"."ShopOffer" ("shopId","productId","priceInCents","updatedAt") VALUES (9,'demo-agua-500',0,now())`,
      ),
    ).rejects.toThrow(/ShopOffer_priceInCents_positive/);
  });

  it('reexecutar o seed converge os dados do produto sem mexer em preço nem estoque', async () => {
    // Banco semeado antes da US-30a: produto sem categoria e com o nome antigo.
    await runScript(`
      UPDATE "${SCHEMA}"."CatalogProduct" SET "name" = 'Brahma Duplo Malte 350 ml', "categoryId" = NULL, "dosage" = NULL, "containerType" = NULL, "position" = 0 WHERE "id" = 'demo-brahma-350';
      UPDATE "${SCHEMA}"."ShopOffer" SET "priceInCents" = 999 WHERE "shopId" = 1 AND "productId" = 'demo-brahma-350';
      UPDATE "${SCHEMA}"."StockItem" SET "onHand" = 5 WHERE "shopId" = 1 AND "productId" = 'demo-brahma-350';
    `);
    await runScript(sqlFor('seed/demo-catalog.sql'));
    await runScript(sqlFor('seed/demo-catalog.sql'));

    const entries = await catalog().listActiveOffers(1, 1000);
    expect(entries).toHaveLength(41);
    expect(entries[0]).toMatchObject({
      productId: 'demo-brahma-350',
      name: 'Brahma Duplo Malte',
      category: { id: 'cervejas', title: 'Cervejas' },
      dosage: '350 ml',
      containerType: 'Lata',
      priceInCents: 999,
    });
    const stock = await prisma.stockItem.findUniqueOrThrow({
      where: { shopId_productId: { shopId: 1, productId: 'demo-brahma-350' } },
    });
    expect(stock.onHand).toBe(5);
  });
});
