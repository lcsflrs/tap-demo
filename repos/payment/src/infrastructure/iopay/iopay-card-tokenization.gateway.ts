import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import {
  AssociatedCard,
  CardTokenizationGateway,
  CardTokenizationSession,
  IopayBuyerInput,
} from 'src/domain/repositories/card-tokenization.gateway';
import {
  IOPAY_STUB_ACCESS_TOKEN,
  IOPAY_STUB_TOKENIZE_URL,
  isIopayStubEnabled,
} from './iopay-stub';
import { IopayClient, record } from './iopay-client';

@Injectable()
export class IopayCardTokenizationGateway extends CardTokenizationGateway {
  private readonly logger = new Logger(IopayCardTokenizationGateway.name);
  constructor(private readonly client: IopayClient = new IopayClient()) {
    super();
  }

  async createSession(): Promise<CardTokenizationSession> {
    if (isIopayStubEnabled()) {
      this.logger.warn('IOPay stub: simulating tokenization session');
      return {
        accessToken: IOPAY_STUB_ACCESS_TOKEN,
        expiresInSeconds: 600,
        tokenizeUrl: IOPAY_STUB_TOKENIZE_URL,
      };
    }

    const { accessToken, expiresAtEpoch } = await this.client.bearer('special');
    const now = Math.floor(Date.now() / 1000);
    return {
      accessToken,
      expiresInSeconds: Math.max(0, expiresAtEpoch - now),
      tokenizeUrl: `${this.client.baseUrl}v1/card/tokenize/token`,
    };
  }

  async ensureBuyer(input: IopayBuyerInput): Promise<string> {
    if (isIopayStubEnabled()) {
      this.logger.warn('IOPay stub: simulating buyer create');
      return `stub-customer-${input.email}`;
    }

    const token = await this.client.bearer('api');
    const body: Record<string, unknown> = {
      first_name: input.firstName,
      email: input.email,
      taxpayer_id: input.taxpayerId,
    };
    if (input.lastName) body.last_name = input.lastName;
    if (input.phoneNumber) body.phone_number = input.phoneNumber;

    const { response, payload } = await this.client.request(
      'POST',
      'v1/customer/new',
      body,
      token,
    );

    if (response.status === 409) {
      const existingId = this.readId(payload, [
        'id',
        'id_customer',
        'customer_id',
        'idCustomer',
      ]);
      if (existingId) return existingId;
      this.logger.warn('IOPay buyer already exists');
      throw new BadGatewayException(
        'IOPay buyer already exists but id was not returned',
      );
    }

    if (!response.ok) {
      this.logger.warn(`IOPay create buyer failed [${response.status}]`);
      throw new BadGatewayException('IOPay create buyer failed');
    }

    const id = this.readId(payload, [
      'id',
      'id_customer',
      'customer_id',
      'idCustomer',
    ]);
    if (!id) {
      throw new BadGatewayException('IOPay create buyer returned no id');
    }
    return id;
  }

  async associateToken(
    iopayCustomerId: string,
    token: string,
  ): Promise<AssociatedCard> {
    if (isIopayStubEnabled()) {
      this.logger.warn('IOPay stub: simulating card associate');
      return {
        providerCardId: `stub-card-${token}`,
        cardToken: token,
        first4Digits: '',
        last4Digits: '',
        brand: '',
        expirationMonth: '',
        expirationYear: '',
        holderName: '',
      };
    }

    const special = await this.client.bearer('special');
    const { response, payload } = await this.client.request(
      'POST',
      'v1/card/associate_token_with_customer',
      { id_customer: iopayCustomerId, token },
      special,
    );

    if (!response.ok) {
      this.logger.warn(`IOPay associate card failed [${response.status}]`);
      throw new BadGatewayException('IOPay associate card failed');
    }

    const card = this.readAssociatedCard(payload, token);
    if (!card.providerCardId) {
      throw new BadGatewayException('IOPay associate card returned no card id');
    }
    return card;
  }

  private readAssociatedCard(
    payload: unknown,
    fallbackToken: string,
  ): AssociatedCard {
    const root = record(payload);
    const cardRecord = record(root.card);
    const cards = Array.isArray(root.cards) ? root.cards : [];
    const lastCard = record(cards[cards.length - 1]);
    const src =
      Object.keys(cardRecord).length > 0
        ? cardRecord
        : Object.keys(lastCard).length > 0
          ? lastCard
          : root;

    return {
      providerCardId: this.readId(src, ['id_card', 'idCard', 'card_id', 'id']),
      cardToken: this.readId(src, ['token', 'id']) || fallbackToken,
      first4Digits: this.readId(src, ['first4_digits', 'first4Digits']),
      last4Digits: this.readId(src, ['last4_digits', 'last4Digits']),
      brand: this.readId(src, ['brand', 'card_brand', 'cardBrand']),
      expirationMonth: this.readId(src, [
        'expiration_month',
        'expirationMonth',
      ]),
      expirationYear: this.readId(src, ['expiration_year', 'expirationYear']),
      holderName: this.readId(src, ['holder_name', 'holderName']),
    };
  }

  private readId(payload: unknown, keys: string[]): string {
    const root = record(payload);
    for (const key of keys) {
      const value = root[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    if (root.data && typeof root.data === 'object') {
      return this.readId(root.data, keys);
    }
    return '';
  }
}
