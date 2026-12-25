import { Transactional } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import { PartnerSellerDirectory } from 'src/domain/repositories/partner-seller-directory';

const PRODUCER = 'partner-service';

export type SelectOperationSellerResult = {
  operationId: string;
  sellerId: string;
};

export class SelectOperationSellerCommand implements ICommand {
  constructor(
    public readonly operationId: string,
    public readonly sellerId: string,
  ) {}
}

@CommandHandler(SelectOperationSellerCommand)
export class SelectOperationSellerHandler implements ICommandHandler<
  SelectOperationSellerCommand,
  SelectOperationSellerResult
> {
  constructor(
    private readonly operations: OperationRepository,
    private readonly sellers: PartnerSellerDirectory,
    private readonly publisher: DomainEventPublisher,
  ) {}

  @Transactional()
  async execute(
    command: SelectOperationSellerCommand,
  ): Promise<SelectOperationSellerResult> {
    const operationId = this.toId(command.operationId, 'operationId');
    const sellerId = this.toId(command.sellerId, 'sellerId');
    const operation = await this.requireOperation(operationId);
    if (!(await this.sellers.contains(operation.partnerId, sellerId))) {
      throw new UnprocessableEntityException(
        'Seller is not linked to the Operation owner',
      );
    }

    const result = {
      operationId: operationId.toJSON(),
      sellerId: sellerId.toJSON(),
    };
    let selected = operation.sellerId;
    if (!selected) {
      operation.selectInitialSeller(sellerId);
      if (await this.operations.update(operation, null)) {
        await this.publisher.publishFrom(operation, { producer: PRODUCER });
        return result;
      }
      // Outra transação venceu. Só ela publica o evento da seleção inicial.
      selected = (await this.requireOperation(operationId)).sellerId;
    }
    if (!selected?.equals(sellerId)) {
      throw new ConflictException(
        'Operation already has a different seller selected',
      );
    }
    return result;
  }

  private async requireOperation(id: Id) {
    const operation = await this.operations.findById(id);
    if (!operation) {
      throw new NotFoundException(`Operation ${id.toJSON()} not found`);
    }
    return operation;
  }

  private toId(value: string, field: string): Id {
    try {
      return new Id(value);
    } catch {
      throw new BadRequestException(`${field} is required`);
    }
  }
}
