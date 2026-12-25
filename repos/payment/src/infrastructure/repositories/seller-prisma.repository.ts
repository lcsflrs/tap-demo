import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import {
  ConflictException,
  GatewayTimeoutException,
  Injectable,
} from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import {
  SellerReference,
  SellerRepository,
  SellerReservation,
} from 'src/domain/repositories/seller.repository';
import { PrismaClient, Prisma } from '../../../generated/prisma/client';

@Injectable()
export class SellerPrismaRepository extends SellerRepository {
  constructor(
    private readonly host: TransactionHost<
      TransactionalAdapterPrisma<PrismaClient>
    >,
  ) {
    super();
  }

  async findForResolution(sellerId: Id): Promise<SellerReference | null> {
    try {
      const row = await this.host.tx.seller.findUnique({
        where: { id: sellerId.toJSON() },
        select: { providerScope: true, providerSellerId: true },
      });
      if (!row) return null;
      return {
        providerScope: new Id(row.providerScope),
        providerSellerId: row.providerSellerId
          ? new Id(row.providerSellerId)
          : null,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P1002', 'P1008', 'P2024'].includes(error.code)
      ) {
        throw new GatewayTimeoutException('Seller lookup timed out');
      }
      throw error;
    }
  }

  async reserve(
    taxpayerId: Id,
    providerScope: Id,
    idempotencyKey: Id,
    requestHash: string,
  ): Promise<SellerReservation> {
    const tx = this.host.tx;
    const document = taxpayerId.toJSON();
    const key = idempotencyKey.toJSON();
    await tx.seller.createMany({
      data: { taxpayerId: document, providerScope: providerScope.toJSON() },
      skipDuplicates: true,
    });
    const seller = await tx.seller.findUniqueOrThrow({
      where: { taxpayerId: document },
      // A matching CNPJ alone says nothing about the supplied representative.
      include: {
        requests: {
          where: { requestHash, confirmedAt: { not: null } },
          select: { confirmedAt: true },
          take: 1,
        },
      },
    });
    if (seller.providerScope !== providerScope.toJSON()) {
      throw new ConflictException('Seller belongs to another provider account');
    }
    const confirmedAt = seller.requests[0]?.confirmedAt;
    await tx.sellerRegistrationRequest.createMany({
      data: {
        idempotencyKey: key,
        requestHash,
        sellerId: seller.id,
        confirmedAt,
      },
      skipDuplicates: true,
    });
    const request = await tx.sellerRegistrationRequest.findUniqueOrThrow({
      where: { idempotencyKey: key },
    });
    if (request.requestHash !== requestHash || request.sellerId !== seller.id) {
      throw new ConflictException(
        'Seller registration key already used for another request',
      );
    }
    // A concurrent reservation can commit after confirm() updated matching keys.
    // Only reuse proof from the same Seller, provider scope and request hash.
    if (seller.providerSellerId && confirmedAt && !request.confirmedAt) {
      await tx.sellerRegistrationRequest.updateMany({
        where: { idempotencyKey: key, confirmedAt: null },
        data: { confirmedAt },
      });
    }
    return {
      sellerId: new Id(seller.id),
      confirmed: Boolean(
        seller.providerSellerId && (request.confirmedAt || confirmedAt),
      ),
    };
  }

  async startCreation(sellerId: Id): Promise<boolean> {
    const result = await this.host.tx.seller.updateMany({
      where: {
        id: sellerId.toJSON(),
        providerSellerId: null,
        creationStartedAt: null,
      },
      data: { creationStartedAt: new Date() },
    });
    return result.count === 1;
  }

  async releaseDeniedCreation(sellerId: Id): Promise<void> {
    await this.host.tx.seller.updateMany({
      where: { id: sellerId.toJSON(), providerSellerId: null },
      data: { creationStartedAt: null },
    });
  }

  async confirm(
    sellerId: Id,
    providerSellerId: Id,
    requestHash: string,
  ): Promise<void> {
    const id = sellerId.toJSON();
    const external = providerSellerId.toJSON();
    try {
      const result = await this.host.tx.seller.updateMany({
        where: { id, providerSellerId: null },
        data: { providerSellerId: external, creationStartedAt: null },
      });
      if (!result.count) {
        const current = await this.host.tx.seller.findUniqueOrThrow({
          where: { id },
        });
        if (current.providerSellerId !== external) {
          throw new ConflictException('Inconsistent seller mapping');
        }
      }
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Inconsistent seller mapping');
      }
      throw error;
    }
    await this.host.tx.sellerRegistrationRequest.updateMany({
      where: { sellerId: id, requestHash, confirmedAt: null },
      data: { confirmedAt: new Date() },
    });
  }
}
