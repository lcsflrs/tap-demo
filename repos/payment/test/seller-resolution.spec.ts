import {
  BadRequestException,
  GatewayTimeoutException,
  NotFoundException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  ResolveSellerHandler,
  ResolveSellerQuery,
} from '../src/application/seller/queries/resolve-seller.handler';
import { IopayClient } from '../src/infrastructure/iopay/iopay-client';
import { IopaySellerEligibilityGateway } from '../src/infrastructure/iopay/iopay-seller-eligibility.gateway';

describe('P-03 — consulta de aptidão', () => {
  const base = 'https://sandbox.api.iopay.com.br/api/';
  const settings = {
    NODE_ENV: 'test',
    IOPAY_STUB: 'false',
    IOPAY_API_BASE_URL: base,
    IOPAY_AUTH_EMAIL: 'test@example.invalid',
    IOPAY_AUTH_SECRET: 'test-only',
    IOPAY_AUTH_IO_SELLER_ID: 'platform',
    IOPAY_SELLER_CREATOR_ID: 'creator',
    PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS: '5000',
  };
  const originalFetch = globalThis.fetch;
  const saved = new Map<string, string | undefined>();
  const query = new ResolveSellerQuery(randomUUID());
  const details = {
    io_seller_id: 'provider-id',
    created_by: 'creator',
    status: 'active',
    online_payments: 1,
    enable_credit: 'S',
    enable_pix: 'N',
  };
  const requests: { url: string; init: RequestInit }[] = [];
  const findById = jest.fn();
  let handler: ResolveSellerHandler;
  let login: () => Response;
  let reply: () => Response;

  beforeEach(() => {
    for (const [key, value] of Object.entries(settings)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    requests.length = 0;
    login = () => Response.json({ access_token: 'api', expires_in: 3600 });
    reply = () => Response.json(details);
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init: RequestInit = {},
    ) => {
      const url = String(input);
      requests.push({ url, init });
      return url === base + 'auth/login' ? login() : reply();
    }) as unknown as typeof fetch;
    const gateway = new IopaySellerEligibilityGateway(new IopayClient());
    findById.mockReset().mockResolvedValue({
      providerScope: gateway.scope,
      providerSellerId: new Id('provider-id'),
    });
    handler = new ResolveSellerHandler(
      {
        findForResolution: findById,
        reserve: jest.fn(),
        startCreation: jest.fn(),
        releaseDeniedCreation: jest.fn(),
        confirm: jest.fn(),
      },
      gateway,
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('aceita crédito ou Pix e consulta sempre a referência persistida', async () => {
    const result = { sellerId: query.sellerId };
    expect(await handler.execute(query)).toEqual(result);
    reply = () =>
      Response.json({
        ...details,
        online_payments: '1',
        enable_credit: 'N',
        enable_pix: 'S',
      });
    expect(await handler.execute(query)).toEqual(result);
    expect(requests.map(({ url }) => url)).toEqual([
      base + 'auth/login',
      base + 'v1/sellers/get/provider-id',
      base + 'v1/sellers/get/provider-id',
    ]);
    expect(requests[1].init).toMatchObject({
      method: 'GET',
      headers: { Authorization: 'Bearer api' },
      redirect: 'error',
    });
    expect(requests[0].init.signal).toBe(requests[1].init.signal);
  });

  it('recusa cadastro pendente, inativo, offline ou sem os meios do piloto', async () => {
    for (const record of [
      { status: 'pending', enable_pix: 'S' },
      { status: 'inactive' },
      { online_payments: '0' },
      { online_payments: 0 },
      { enable_credit: 'N', enable_pix: 'N' },
    ]) {
      reply = () => Response.json({ ...details, ...record });
      await rejects(handler.execute(query), PreconditionFailedException);
    }
  });

  it('não resolve IDs inválidos, ausentes ou mapeados em outra conta', async () => {
    for (const id of ['', ' ', '123', '../external', 'external']) {
      await rejects(
        handler.execute(new ResolveSellerQuery(id)),
        BadRequestException,
      );
    }
    expect(findById).not.toHaveBeenCalled();
    findById.mockResolvedValueOnce(null);
    await rejects(handler.execute(query), NotFoundException);
    findById.mockResolvedValueOnce({
      providerScope: new Id('other'),
      providerSellerId: new Id('provider-id'),
    });
    await rejects(handler.execute(query), PreconditionFailedException);
    expect(requests).toHaveLength(0);
  });

  it('bloqueia o simulador e não consulta a API com origem divergente', async () => {
    process.env.IOPAY_STUB = 'true';
    await rejects(handler.execute(query), ServiceUnavailableException);
    process.env.IOPAY_STUB = 'false';
    process.env.NODE_ENV = 'production';
    await rejects(handler.execute(query), ServiceUnavailableException);
    expect(requests).toHaveLength(0);
  });

  it('trata identidade incompatível, dados incompletos e indicadores ambíguos como indisponibilidade', async () => {
    for (const record of [
      { io_seller_id: 'another' },
      { created_by: 'another' },
      { status: undefined },
      { enable_credit: 'false' },
      { online_payments: 'true' },
      { enable_pix: undefined },
      { error: { category: 'unknown' } },
    ]) {
      reply = () => Response.json({ ...details, ...record });
      await rejects(handler.execute(query), ServiceUnavailableException);
    }
    reply = () => new Response('bad JSON');
    await rejects(handler.execute(query), ServiceUnavailableException);
  });

  it('propaga falha do login e da consulta sem revelar a causa ou simular ausência', async () => {
    login = () => Response.json({ error: 'secret' }, { status: 401 });
    await rejects(handler.execute(query), ServiceUnavailableException);
    login = () => Response.json({ access_token: 'api' });
    for (const status of [401, 403, 404, 429, 500]) {
      reply = () =>
        Response.json({ error: { category: 'unknown' } }, { status });
      await rejects(handler.execute(query), ServiceUnavailableException);
    }
    reply = () => {
      throw new Error('internal URL and credentials');
    };
    await rejects(
      handler.execute(query),
      /^ServiceUnavailableException: Seller resolution unavailable$/,
    );
  });

  it('respeita o deadline mais curto e não consulta a API quando o banco atrasa', async () => {
    await rejects(
      handler.execute(new ResolveSellerQuery(query.sellerId, Date.now() - 1)),
      GatewayTimeoutException,
    );
    expect(findById).not.toHaveBeenCalled();
    findById.mockImplementationOnce(async () => {
      await Bun.sleep(80);
      return {
        providerScope: new Id('sandbox.api.iopay.com.br/platform/creator'),
        providerSellerId: new Id('provider-id'),
      };
    });
    await rejects(
      handler.execute(new ResolveSellerQuery(query.sellerId, Date.now() + 25)),
      GatewayTimeoutException,
    );
    await Bun.sleep(100);
    expect(requests).toHaveLength(0);
  });

  it('diferencia deadline do provedor e indisponibilidade do banco', async () => {
    findById.mockRejectedValueOnce(new Error('private db error'));
    await rejects(handler.execute(query), ServiceUnavailableException);
    reply = () => new Response('timeout', { status: 504 });
    await rejects(handler.execute(query), GatewayTimeoutException);
  });
});
