import { Id } from '@tap/kernel/domain';

export type SellerReservation = {
  readonly sellerId: Id;
  readonly confirmed: boolean;
};

export type SellerReference = {
  readonly providerScope: Id;
  readonly providerSellerId: Id | null;
};

export abstract class SellerRepository {
  abstract findForResolution(sellerId: Id): Promise<SellerReference | null>;

  /** A conflicting request key or account must roll back the reservation. */
  abstract reserve(
    taxpayerId: Id,
    providerScope: Id,
    idempotencyKey: Id,
    requestHash: string,
  ): Promise<SellerReservation>;

  abstract startCreation(sellerId: Id): Promise<boolean>;
  abstract releaseDeniedCreation(sellerId: Id): Promise<void>;
  abstract confirm(
    sellerId: Id,
    providerSellerId: Id,
    requestHash: string,
  ): Promise<void>;
}
