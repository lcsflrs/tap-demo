import { Id } from '@tap/kernel/domain';
import { SellerEligibility } from '../model/seller-eligibility';

export abstract class SellerEligibilityGateway {
  abstract get scope(): Id;

  /** null significa ausência confirmada no provedor. Falhas de consulta propagam. */
  abstract lookup(
    providerSellerId: Id,
    signal: AbortSignal,
  ): Promise<SellerEligibility | null>;
}
