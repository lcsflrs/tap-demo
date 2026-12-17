import { describe, expect, it, jest } from 'bun:test';
import { OutboxHealth } from './outbox-health';

function setup(count: (args: unknown) => Promise<number>) {
  const prisma = { messageOutbox: { count: jest.fn(count) } };
  const now = new Date('2026-12-17T12:00:00Z');
  const health = new OutboxHealth(prisma as never, 60_000, () => now);
  return { health, prisma, now };
}

describe('OutboxHealth.snapshot', () => {
  it('conta FAILED e PENDING ou CLAIMED mais velhos que o limite', async () => {
    const { health, prisma, now } = setup(async (args) => {
      const where = (args as { where: { status: string } }).where;
      return where.status === 'FAILED' ? 2 : 5;
    });

    const snapshot = await health.snapshot();

    expect(snapshot).toEqual({ failed: 2, stalePending: 5 });
    expect(prisma.messageOutbox.count).toHaveBeenCalledWith({
      where: { status: 'FAILED' },
    });
    const cutoff = new Date(now.getTime() - 60_000);
    expect(prisma.messageOutbox.count).toHaveBeenCalledWith({
      where: {
        OR: [
          { status: 'PENDING', createdAt: { lt: cutoff } },
          { status: 'CLAIMED', claimedAt: { lt: cutoff } },
        ],
      },
    });
  });

  it('devolve null nas contagens quando o banco falha', async () => {
    const { health } = setup(async () => {
      throw new Error('db down');
    });

    expect(await health.snapshot()).toEqual({
      failed: null,
      stalePending: null,
    });
  });
});
