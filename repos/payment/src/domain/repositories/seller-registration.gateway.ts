import { Id } from '@tap/kernel/domain';
import { SellerProfile } from '../model/seller-profile';

export type SellerCreation =
  | { status: 'confirmed'; providerSellerId: Id }
  | { status: 'duplicate' | 'denied' | 'unauthorized' };

export type SellerRegistrationOptions = {
  mcc: number;
  statementDescriptor: string;
};

export abstract class SellerRegistrationGateway {
  abstract get scope(): Id;
  /** Validate provider requirements before reserving a document. */
  abstract prepare(
    profile: SellerProfile,
    options: SellerRegistrationOptions,
  ): SellerRegistrationOptions;
  /** Only a definitive absence returns null. */
  abstract find(profile: SellerProfile): Promise<Id | null>;
  abstract create(
    profile: SellerProfile,
    options: SellerRegistrationOptions,
  ): Promise<SellerCreation>;
}
