import { Transactional } from '@nestjs-cls/transactional';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id, ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { INVENTORY_STOCK_ADJUST_REQUESTED_KEY } from 'src/domain/events/routing-keys';
import { StockRuleViolation } from 'src/domain/model/stock-item.aggregate';
import { StockRepository } from 'src/domain/repositories/stock.repository';

const PRODUCER = 'inventory-service';
export const MAX_REASON_LENGTH = 200;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

export interface AdjustStockResult {
  shopId: number;
  productId: string;
  onHand: number;
  reserved: number;
  available: number;
  /** `false` quando a chave de idempotência já tinha sido usada. */
  applied: boolean;
}

/** Entrada ou ajuste de estoque (US-29, ADR-014). */
export class AdjustStockCommand implements ICommand {
  constructor(
    public readonly shopId: number,
    public readonly productId: string,
    public readonly delta: number,
    public readonly reason: string,
    public readonly idempotencyKey: string,
    public readonly adjustedBy: string,
  ) {}
}

@CommandHandler(AdjustStockCommand)
export class AdjustStockHandler implements ICommandHandler<
  AdjustStockCommand,
  AdjustStockResult
> {
  constructor(
    private readonly stockRepository: StockRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly processedInbound: ProcessedInboundEventRepository,
  ) {}

  @Transactional()
  async execute(command: AdjustStockCommand): Promise<AdjustStockResult> {
    const reason = command.reason.trim();
    const key = command.idempotencyKey.trim();
    if (reason.length === 0 || reason.length > MAX_REASON_LENGTH) {
      throw new BadRequestException(
        `reason must have 1..${MAX_REASON_LENGTH} characters`,
      );
    }
    if (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      throw new BadRequestException(
        `idempotencyKey must have 1..${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      );
    }

    const isNew = await this.processedInbound.tryMarkProcessed(
      `stock-adjust:${key}`,
      INVENTORY_STOCK_ADJUST_REQUESTED_KEY,
    );
    const shopId = new Id(String(command.shopId));
    const productId = new Id(command.productId);
    // Chave já usada: só lê; criar a linha seria efeito sem o ajuste.
    const stock = isNew
      ? await this.stockRepository.lockOrCreate(shopId, productId)
      : ((await this.stockRepository.lockForUpdate(shopId, [productId]))[0] ??
        null);
    if (!stock) {
      throw new NotFoundException(
        `No offer (or no stock yet) for product ${command.productId} in shop ${command.shopId}`,
      );
    }

    if (isNew) {
      try {
        stock.adjust(command.delta, reason, command.adjustedBy);
      } catch (error) {
        if (error instanceof StockRuleViolation) {
          throw new BadRequestException(error.message);
        }
        throw error;
      }
      await this.stockRepository.save(stock);
      await this.domainEventPublisher.publishFrom(stock, {
        producer: PRODUCER,
      });
    }

    return {
      shopId: command.shopId,
      productId: command.productId,
      onHand: stock.onHand,
      reserved: stock.reserved,
      available: stock.available,
      applied: isNew,
    };
  }
}
