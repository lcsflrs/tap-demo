import { Propagation, Transactional } from '@nestjs-cls/transactional';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { Bar } from 'src/domain/model/bar.aggregate';
import { ChargeActivationStatus } from 'src/domain/model/charge-activation-status.enum';
import type { BarActivationContext } from 'src/domain/repositories/bar.repository';
import { BarRepository } from 'src/domain/repositories/bar.repository';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import { PartnerSellerDirectory } from 'src/domain/repositories/partner-seller-directory';
import { SellerResolutionGateway } from 'src/domain/repositories/seller-resolution.gateway';

const PRODUCER = 'partner-service';

export type ActivateBarForChargingResult = {
  barId: string;
  ownerOperationId: string;
  chargeActivationStatus: ChargeActivationStatus;
  correlationId?: string;
};

export class ActivateBarForChargingCommand implements ICommand {
  constructor(public readonly barId: string) {}
}

@CommandHandler(ActivateBarForChargingCommand)
export class ActivateBarForChargingHandler implements ICommandHandler<
  ActivateBarForChargingCommand,
  ActivateBarForChargingResult
> {
  constructor(
    private readonly bars: BarRepository,
    private readonly operations: OperationRepository,
    private readonly sellers: PartnerSellerDirectory,
    private readonly payment: SellerResolutionGateway,
    private readonly publisher: DomainEventPublisher,
  ) {}

  @Transactional(Propagation.Never)
  async execute(
    command: ActivateBarForChargingCommand,
  ): Promise<ActivateBarForChargingResult> {
    if (typeof command.barId !== 'string' || !command.barId.trim()) {
      throw new BadRequestException('barId is required');
    }
    const bar = await this.bars.findById(new Id(command.barId));
    if (!bar) throw new NotFoundException('Bar not found');
    if (
      bar.chargeActivationStatus ===
      ChargeActivationStatus.ACTIVATED_FOR_CHARGING
    ) {
      return this.result(bar);
    }

    const owner = await this.operations.findById(bar.ownerOperationId);
    if (!owner) throw new NotFoundException('Owner Operation not found');
    const { partnerId, sellerId } = owner;
    if (!sellerId) {
      throw new PreconditionFailedException(
        'Owner Operation has no selected Seller',
      );
    }
    if (!(await this.sellers.contains(partnerId, sellerId))) {
      throw new PreconditionFailedException(
        'Seller is not linked to the Operation owner',
      );
    }

    const resolved = await this.payment.resolve(sellerId);
    if (!sellerId.equals(resolved.sellerId)) {
      throw new BadGatewayException('Payment confirmed a different Seller');
    }
    return this.activate(bar.id, {
      ownerOperationId: bar.ownerOperationId,
      partnerId,
      sellerId,
    });
  }

  @Transactional()
  private async activate(
    barId: Id,
    confirmed: BarActivationContext,
  ): Promise<ActivateBarForChargingResult> {
    const bar = await this.bars.lockForActivation(barId, confirmed);
    if (!bar) {
      throw new ConflictException(
        'Bar ownership or Seller relationship changed during resolution',
      );
    }
    if (
      bar.chargeActivationStatus ===
      ChargeActivationStatus.ACTIVATED_FOR_CHARGING
    ) {
      return this.result(bar);
    }

    bar.activateForCharging(true);
    await this.bars.update(bar);
    const { correlationId } = await this.publisher.publishFrom(bar, {
      producer: PRODUCER,
    });
    return { ...this.result(bar), correlationId };
  }

  private result(bar: Bar): ActivateBarForChargingResult {
    return {
      barId: bar.id.toJSON(),
      ownerOperationId: bar.ownerOperationId.toJSON(),
      chargeActivationStatus: bar.chargeActivationStatus,
    };
  }
}
