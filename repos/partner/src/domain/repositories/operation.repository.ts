import { Id } from '@tap/kernel/domain';
import { Operation } from '../model/operation.aggregate';
import { OperationName } from '../model/operation-name';

export abstract class OperationRepository {
  abstract save(operation: Operation): Promise<void>;
  /** Returns false if the operation disappeared or its Seller changed since the read. */
  abstract update(
    operation: Operation,
    expectedSellerId: Id | null,
  ): Promise<boolean>;
  abstract findById(id: Id): Promise<Operation | null>;
  abstract existsByPartnerAndName(
    partnerId: Id,
    name: OperationName,
  ): Promise<boolean>;
  abstract findByPartnerId(partnerId: Id): Promise<Operation[]>;
}
