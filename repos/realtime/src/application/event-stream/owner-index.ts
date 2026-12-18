/**
 * Índice `orderId → customerId` em memória (ADR-013). LRU por uso: `remember`
 * renova a entrada (delete + set), e o teto descarta a mais antiga. Perde-se
 * em restart e em reconexão do broker; o modo cliente é fail-closed.
 */
export class OwnerIndex {
  private readonly owners = new Map<string, number>();

  constructor(private readonly maxEntries = 50_000) {}

  remember(orderId: string, customerId: number): void {
    this.owners.delete(orderId);
    this.owners.set(orderId, customerId);
    if (this.owners.size > this.maxEntries) {
      const oldest = this.owners.keys().next().value;
      if (oldest !== undefined) this.owners.delete(oldest);
    }
  }

  ownerOf(orderId: string): number | null {
    return this.owners.get(orderId) ?? null;
  }

  get size(): number {
    return this.owners.size;
  }
}
