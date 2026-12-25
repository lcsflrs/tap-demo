import { Id } from '@tap/kernel/domain';
import { Bar } from '../model/bar.aggregate';

export type BarActivationContext = {
  readonly ownerOperationId: Id;
  readonly partnerId: Id;
  readonly sellerId: Id;
};

export abstract class BarRepository {
  abstract save(bar: Bar): Promise<void>;
  abstract update(bar: Bar): Promise<void>;
  abstract findById(id: Id): Promise<Bar | null>;
  /** Locks the Bar and its confirmed owner relationship until commit, or returns null if it changed. */
  abstract lockForActivation(
    id: Id,
    expected: BarActivationContext,
  ): Promise<Bar | null>;
  abstract listByOwnerOperationId(ownerOperationId: Id): Promise<Bar[]>;
}
