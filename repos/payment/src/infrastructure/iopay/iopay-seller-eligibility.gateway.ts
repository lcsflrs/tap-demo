import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { SellerEligibility } from 'src/domain/model/seller-eligibility';
import { SellerEligibilityGateway } from 'src/domain/repositories/seller-eligibility.gateway';
import { IopayClient, record } from './iopay-client';

@Injectable()
export class IopaySellerEligibilityGateway extends SellerEligibilityGateway {
  constructor(private readonly client: IopayClient) {
    super();
  }

  get scope(): Id {
    return this.client.requireSellerScope();
  }

  async lookup(
    providerSellerId: Id,
    signal: AbortSignal,
  ): Promise<SellerEligibility | null> {
    this.client.requireSellerScope();
    const external = providerSellerId.toJSON();
    if (!/^[A-Za-z0-9_-]+$/.test(external)) {
      throw new ServiceUnavailableException('Invalid seller reference');
    }
    const token = await this.client.bearer('api', signal);
    const { response, payload } = await this.client.request(
      'GET',
      'v1/sellers/get/' + external,
      undefined,
      token,
      signal,
    );
    if (
      [402, 404].includes(response.status) &&
      record(payload.error).category === 'seller_not_found'
    )
      return null;
    if (
      !response.ok ||
      payload.error ||
      payload.io_seller_id !== external ||
      payload.created_by !== this.client.creatorId ||
      typeof payload.status !== 'string' ||
      !payload.status.trim()
    ) {
      throw new ServiceUnavailableException('Unverified seller response');
    }
    return {
      active: payload.status === 'active',
      onlinePayments: this.flag(payload.online_payments, 1, 0),
      credit: this.flag(payload.enable_credit, 'S', 'N'),
      pix: this.flag(payload.enable_pix, 'S', 'N'),
    };
  }

  private flag(
    value: unknown,
    yes: string | number,
    no: string | number,
  ): boolean {
    if (value === yes || value === String(yes)) return true;
    if (value === no || value === String(no)) return false;
    throw new ServiceUnavailableException('Invalid seller capability');
  }
}
