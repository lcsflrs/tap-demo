import {
  BadGatewayException,
  GatewayTimeoutException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { isIopayStubEnabled } from './iopay-stub';

type Token = { accessToken: string; expiresAtEpoch: number };
type Purpose = 'api' | 'special';

@Injectable()
export class IopayClient {
  readonly baseUrl = (
    process.env.IOPAY_API_BASE_URL?.trim() ||
    'https://sandbox.api.iopay.com.br/api/'
  ).replace(/\/?$/, '/');
  readonly sellerId = process.env.IOPAY_AUTH_IO_SELLER_ID?.trim();
  readonly creatorId = process.env.IOPAY_SELLER_CREATOR_ID?.trim();
  private readonly tokens = new Map<Purpose, Token>();

  requireSellerScope(): Id {
    const production = process.env.NODE_ENV === 'production';
    const host = production ? 'api.iopay.com.br' : 'sandbox.api.iopay.com.br';
    if (
      isIopayStubEnabled() ||
      !this.creatorId ||
      !this.sellerId ||
      this.baseUrl !== 'https://' + host + '/api/'
    ) {
      throw new ServiceUnavailableException(
        'IOPay Sellers API is not configured',
      );
    }
    return new Id([host, this.sellerId, this.creatorId].join('/'));
  }

  async bearer(purpose: Purpose, signal?: AbortSignal): Promise<Token> {
    const now = Math.floor(Date.now() / 1000);
    const cached = this.tokens.get(purpose);
    if (cached && cached.expiresAtEpoch > now + 10) return cached;

    const email = process.env.IOPAY_AUTH_EMAIL?.trim();
    const secret = process.env.IOPAY_AUTH_SECRET?.trim();
    if (!email || !secret || !this.sellerId) {
      throw new ServiceUnavailableException(
        'IOPay credentials are not configured',
      );
    }
    const special = purpose === 'special';
    const { response, payload } = await this.request(
      'POST',
      special ? 'v1/card/authentication' : 'auth/login',
      { email, secret, io_seller_id: this.sellerId },
      undefined,
      signal,
    );
    if (!response.ok) {
      throw new BadGatewayException(
        special ? 'IOPay authentication failed' : 'IOPay seller login failed',
      );
    }

    const data = record(payload.data);
    const accessToken =
      payload.access_token ??
      payload.accessToken ??
      data.access_token ??
      data.accessToken;
    if (typeof accessToken !== 'string' || !accessToken.trim()) {
      throw new BadGatewayException('IOPay authentication returned no token');
    }
    const expires =
      payload.expires_in ??
      payload.expiresIn ??
      data.expires_in ??
      data.expiresIn;
    const ttl =
      typeof expires === 'number' && expires > 0
        ? Math.floor(expires)
        : special
          ? 600
          : 3600;
    const token = {
      accessToken: accessToken.trim(),
      expiresAtEpoch: now + ttl,
    };
    this.tokens.set(purpose, token);
    return token;
  }

  async request(
    method: 'POST' | 'GET',
    path: string,
    body?: unknown,
    token?: Token,
    signal?: AbortSignal,
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) headers.Authorization = 'Bearer ' + token.accessToken;
    try {
      const response = await fetch(this.baseUrl + path, {
        method,
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(5000),
      });
      if (response.status === 401 && token) {
        for (const [purpose, cached] of this.tokens) {
          if (cached === token) this.tokens.delete(purpose);
        }
      }
      if (signal && [408, 504].includes(response.status)) {
        throw new GatewayTimeoutException('IOPay request timed out');
      }
      const text = await response.text();
      return { response, payload: record(text ? JSON.parse(text) : {}) };
    } catch (error) {
      if (
        signal &&
        (signal.aborted ||
          error instanceof GatewayTimeoutException ||
          (error instanceof Error && error.name === 'TimeoutError'))
      ) {
        throw new GatewayTimeoutException('IOPay request timed out');
      }
      // URLs may include a tax document. Never forward fetch errors or bodies.
      throw new ServiceUnavailableException('IOPay request unavailable');
    }
  }
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
