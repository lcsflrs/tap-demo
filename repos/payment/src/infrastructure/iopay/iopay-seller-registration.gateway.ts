import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { SellerProfile } from 'src/domain/model/seller-profile';
import {
  SellerCreation,
  SellerRegistrationGateway,
  SellerRegistrationOptions,
} from 'src/domain/repositories/seller-registration.gateway';
import { IopayClient, record } from './iopay-client';
import { mapSellerCreation } from './iopay-seller.mapper';

@Injectable()
export class IopaySellerRegistrationGateway extends SellerRegistrationGateway {
  constructor(private readonly client: IopayClient) {
    super();
  }

  get scope(): Id {
    return this.client.requireSellerScope();
  }

  prepare(
    profile: SellerProfile,
    { mcc, statementDescriptor }: SellerRegistrationOptions,
  ): SellerRegistrationOptions {
    if (!Number.isInteger(mcc) || mcc < 1000 || mcc > 9999) {
      throw new BadRequestException('Invalid MCC');
    }
    if (
      typeof statementDescriptor !== 'string' ||
      statementDescriptor.trim().length < 5 ||
      statementDescriptor.trim().length > 40
    ) {
      throw new BadRequestException('Invalid statement descriptor');
    }
    if (profile.business && profile.business.name.length > 100) {
      throw new BadRequestException('Business name exceeds IO Pay limit');
    }
    return { mcc, statementDescriptor: statementDescriptor.trim() };
  }

  async find(profile: SellerProfile): Promise<Id | null> {
    this.client.requireSellerScope();
    const token = await this.client.bearer('api');
    const { response, payload } = await this.client.request(
      'GET',
      'v1/sellers/search/' + profile.taxpayerId.toJSON(),
      undefined,
      token,
    );
    if (
      response.status === 402 &&
      record(payload.error).category === 'seller_not_found'
    ) {
      return null;
    }
    if (response.status === 403)
      throw new ForbiddenException('IOPay seller lookup denied');
    if (!response.ok)
      throw new ServiceUnavailableException('IOPay seller lookup unavailable');
    return this.verify(payload, profile);
  }

  async create(
    profile: SellerProfile,
    options: SellerRegistrationOptions,
  ): Promise<SellerCreation> {
    this.client.requireSellerScope();
    // A failed login is safe to retry. Once dispatched, a lost response is not.
    const token = await this.client.bearer('api').catch(() => null);
    if (!token) return { status: 'unauthorized' };
    const resource = profile.business ? 'businesses' : 'individuals';
    const { response, payload } = await this.client.request(
      'POST',
      'v1/sellers/create/' + resource,
      mapSellerCreation(profile, options),
      token,
    );
    if (response.status === 401) return { status: 'unauthorized' };
    if (response.ok) {
      return {
        status: 'confirmed',
        providerSellerId: this.verify(payload, profile),
      };
    }
    const category = record(payload.error).category;
    if (
      (response.status === 400 || response.status === 409) &&
      category === 'duplicate_taxpayer_id'
    ) {
      return { status: 'duplicate' };
    }
    if (
      [400, 403, 422].includes(response.status) &&
      typeof category === 'string'
    ) {
      return { status: 'denied' };
    }
    throw new ServiceUnavailableException(
      'IOPay seller creation requires reconciliation',
    );
  }

  private verify(data: Record<string, unknown>, profile: SellerProfile): Id {
    const external = data.io_seller_id;
    if (
      data.error ||
      typeof external !== 'string' ||
      !external.trim() ||
      !data.created_by ||
      !data.taxpayer_id ||
      !data.type
    ) {
      throw new ServiceUnavailableException(
        'Incomplete IO Pay seller response',
      );
    }
    if (
      data.created_by !== this.client.creatorId ||
      data.taxpayer_id !== profile.taxpayerId.toJSON() ||
      data.type !== (profile.business ? 'business' : 'individual') ||
      (profile.business && data.owner_taxpayer_id !== profile.owner.cpf)
    ) {
      throw new ForbiddenException(
        'IOPay seller identity could not be verified',
      );
    }
    return new Id(external.trim());
  }
}
