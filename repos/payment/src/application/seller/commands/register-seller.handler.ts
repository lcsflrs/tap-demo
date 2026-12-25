import { Propagation, Transactional } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { createHash } from 'node:crypto';
import {
  SellerProfile,
  SellerProfileInput,
} from 'src/domain/model/seller-profile';
import {
  SellerRegistrationGateway,
  SellerRegistrationOptions,
} from 'src/domain/repositories/seller-registration.gateway';
import { SellerRepository } from 'src/domain/repositories/seller.repository';

export class RegisterSellerCommand implements ICommand {
  constructor(
    readonly idempotencyKey: string,
    readonly input: SellerProfileInput & SellerRegistrationOptions,
  ) {}
}

export type RegisteredSellerResult = { sellerId: string };

@CommandHandler(RegisterSellerCommand)
export class RegisterSellerHandler implements ICommandHandler<
  RegisterSellerCommand,
  RegisteredSellerResult
> {
  constructor(
    private readonly sellers: SellerRepository,
    private readonly gateway: SellerRegistrationGateway,
  ) {}

  // HTTP must not run in a caller's transaction. Each write commits separately.
  @Transactional(Propagation.Never)
  async execute(
    command: RegisterSellerCommand,
  ): Promise<RegisteredSellerResult> {
    if (
      typeof command.idempotencyKey !== 'string' ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(command.idempotencyKey)
    ) {
      throw new BadRequestException('Invalid seller registration key');
    }
    let profile: SellerProfile;
    try {
      profile = SellerProfile.create(command.input);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Invalid seller',
      );
    }
    const options = this.gateway.prepare(profile, command.input);
    const requestHash = createHash('sha256')
      .update(JSON.stringify({ profile, options }))
      .digest('hex');
    const { sellerId, confirmed } = await this.reserve(
      profile.taxpayerId,
      this.gateway.scope,
      new Id(command.idempotencyKey),
      requestHash,
    );
    if (confirmed) return { sellerId: sellerId.toJSON() };

    let external = await this.gateway.find(profile);
    if (!external) {
      if (!(await this.startCreation(sellerId))) {
        throw new ServiceUnavailableException(
          'Seller creation awaiting reconciliation',
        );
      }

      // Only an explicit rejection permits another POST. A lost response leaves
      // the marker in place so re-execution can only reconcile by document.
      const creation = await this.gateway.create(profile, options);
      if (creation.status === 'denied' || creation.status === 'unauthorized') {
        await this.releaseDeniedCreation(sellerId);
        if (creation.status === 'unauthorized') {
          throw new ServiceUnavailableException('Seller authentication failed');
        }
        throw new UnprocessableEntityException('Seller registration denied');
      }
      external =
        creation.status === 'confirmed'
          ? creation.providerSellerId
          : await this.gateway.find(profile);
      if (!external) {
        throw new ServiceUnavailableException(
          'Seller creation awaiting reconciliation',
        );
      }
    }
    await this.confirm(sellerId, external, requestHash);
    return { sellerId: sellerId.toJSON() };
  }

  @Transactional()
  private reserve(document: Id, scope: Id, key: Id, hash: string) {
    return this.sellers.reserve(document, scope, key, hash);
  }

  @Transactional()
  private startCreation(id: Id) {
    return this.sellers.startCreation(id);
  }

  @Transactional()
  private releaseDeniedCreation(id: Id) {
    return this.sellers.releaseDeniedCreation(id);
  }

  @Transactional()
  private confirm(id: Id, external: Id, requestHash: string) {
    return this.sellers.confirm(id, external, requestHash);
  }
}
