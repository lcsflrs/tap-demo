import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  SellerProfile,
  SellerProfileInput,
} from '../src/domain/model/seller-profile';
import { IopayClient } from '../src/infrastructure/iopay/iopay-client';
import { IopaySellerRegistrationGateway } from '../src/infrastructure/iopay/iopay-seller-registration.gateway';
import { individual, business } from './seller-fixtures';

describe('SellerProfile — R-006 e R-007', () => {
  it('normaliza CPF, CNPJ, endereço e telefone', () => {
    const pf = SellerProfile.create(individual());
    const pj = SellerProfile.create(business());
    expect(pf.taxpayerId.toJSON()).toBe('52998224725');
    expect(pj.taxpayerId.toJSON()).toBe('11222333000181');
    expect(pj.owner.address.state).toBe('BA');
    expect(pj.owner.phoneNumber).toBe('71900000000');
    expect(pj.revenue.value).toBe(123456);
  });

  it('recusa blocos incompletos ou incompatíveis, documentos, valores e datas inválidos', () => {
    const pj = business();
    for (const invalid of [
      { ...pj, type: 'PF' },
      { ...individual(), type: 'PJ' },
      { ...pj, business: { ...pj.business, name: 'X' } },
      { ...pj, business: { ...pj.business, address: undefined } },
      { ...pj, business: { ...pj.business, cnpj: '11222333000180' } },
      individual('11111111111'),
      individual('52998224724'),
      { ...pj, owner: { ...pj.owner, birthdate: '2000-02-31' } },
      { ...pj, revenueInCents: 1.5 },
      { ...pj, business: { ...pj.business, name: 'X'.repeat(121) } },
    ]) {
      expect(() =>
        SellerProfile.create(invalid as SellerProfileInput),
      ).toThrow();
    }
  });
});

describe('Sellers API — HTTP simulado', () => {
  const originalFetch = globalThis.fetch;
  const base = 'https://sandbox.api.iopay.com.br/api/';
  const settings = {
    NODE_ENV: 'test',
    IOPAY_API_BASE_URL: base,
    IOPAY_STUB: 'false',
    IOPAY_AUTH_EMAIL: 'platform@example.invalid',
    IOPAY_AUTH_SECRET: 'test-only',
    IOPAY_AUTH_IO_SELLER_ID: 'platform',
    IOPAY_SELLER_CREATOR_ID: 'creator',
  };
  const saved = new Map<string, string | undefined>();
  const pf = SellerProfile.create(individual());
  const pj = SellerProfile.create(business());
  const options = { mcc: 5499, statementDescriptor: 'BAR TESTE' };
  const found = {
    created_by: 'creator',
    taxpayer_id: '52998224725',
    type: 'individual',
    io_seller_id: 'remote-1',
    status: 'pending',
  };
  const requests: { url: string; init: RequestInit }[] = [];
  let gateway: IopaySellerRegistrationGateway;
  let next: () => Response;

  beforeEach(() => {
    for (const [key, value] of Object.entries(settings)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    requests.length = 0;
    next = () => Response.json(found);
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        requests.push({ url, init });
        return url === base + 'auth/login'
          ? Response.json({ access_token: 'api-token', expires_in: 3600 })
          : next();
      },
    ) as unknown as typeof fetch;
    gateway = new IopaySellerRegistrationGateway(new IopayClient());
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('valida MCC, descritor e limite da razão social antes da reserva', () => {
    expect(
      gateway.prepare(pf, { ...options, statementDescriptor: ' BAR TESTE ' }),
    ).toEqual(options);
    expect(() => gateway.prepare(pf, { ...options, mcc: 9 })).toThrow();
    expect(() =>
      gateway.prepare(pj, { ...options, statementDescriptor: 'X' }),
    ).toThrow();
    const company = business();
    company.business.name = 'X'.repeat(120);
    const profile = SellerProfile.create(company);
    expect(() => gateway.prepare(profile, options)).toThrow();
    expect(requests).toHaveLength(0);
  });

  it('faz novo login após 401 sem repetir a criação automaticamente', async () => {
    next = () => Response.json({}, { status: 401 });
    expect(await gateway.create(pf, options)).toEqual({
      status: 'unauthorized',
    });
    next = () => Response.json(found);
    expect((await gateway.find(pf))?.toJSON()).toBe('remote-1');
    expect(requests.map((r) => r.url)).toEqual([
      base + 'auth/login',
      base + 'v1/sellers/create/individuals',
      base + 'auth/login',
      base + 'v1/sellers/search/52998224725',
    ]);
  });

  it('usa login principal, busca CPF sem pontuação e reconhece um cadastro pendente', async () => {
    expect((await gateway.find(pf))?.toJSON()).toBe('remote-1');
    expect(requests.map((r) => r.url)).toEqual([
      base + 'auth/login',
      base + 'v1/sellers/search/52998224725',
    ]);
    expect(requests[1].init.method).toBe('GET');
    expect(requests[1].init.headers).toMatchObject({
      Authorization: 'Bearer api-token',
    });
    expect(requests[1].init.redirect).toBe('error');
    expect(requests[1].init.signal).toBeDefined();
  });

  it('somente seller_not_found da busca equivale a ausência', async () => {
    next = () =>
      Response.json(
        { error: { category: 'seller_not_found' } },
        { status: 402 },
      );
    expect(await gateway.find(pf)).toBeNull();
    next = () =>
      Response.json(
        { error: { category: 'invalid_request_error' } },
        { status: 402 },
      );
    await expect(gateway.find(pf)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    next = () => Response.json({}, { status: 403 });
    await expect(gateway.find(pf)).rejects.toBeInstanceOf(ForbiddenException);
    expect(requests.filter((r) => r.init.method === 'POST')).toHaveLength(1);
  });

  it('envia PF e PJ com blocos distintos e usa o mesmo token da API', async () => {
    next = () => Response.json(found, { status: 201 });
    expect((await gateway.create(pf, options)).status).toBe('confirmed');
    next = () =>
      Response.json(
        {
          ...found,
          type: 'business',
          taxpayer_id: '11222333000181',
          owner_taxpayer_id: found.taxpayer_id,
        },
        { status: 201 },
      );
    expect((await gateway.create(pj, options)).status).toBe('confirmed');
    expect(requests.map((r) => r.url)).toEqual([
      base + 'auth/login',
      base + 'v1/sellers/create/individuals',
      base + 'v1/sellers/create/businesses',
    ]);
    const person = JSON.parse(String(requests[1].init.body));
    expect(person).toMatchObject({
      mcc: 5499,
      statement_descriptor: 'BAR TESTE',
      cpf: found.taxpayer_id,
      phone_number: '(71)900000000',
      revenue: 1234.56,
      address: { zip_code: '40000-000', country_code: 'BR' },
    });
    expect(person.business).toBeUndefined();
    expect(JSON.parse(String(requests[2].init.body))).toMatchObject({
      business: { cnpj: '11222333000181', opening_date: '2019-01-01' },
      owner: { cpf: found.taxpayer_id },
      owner_address: { line2: 100 },
      business_address: { line2: 222 },
    });
  });

  it('bloqueia identidade divergente e resposta sem prova de origem', async () => {
    for (const mismatch of [
      { created_by: 'other' },
      { type: 'business' },
      { taxpayer_id: '11144477735' },
    ]) {
      next = () => Response.json({ ...found, ...mismatch });
      await expect(gateway.find(pf)).rejects.toBeInstanceOf(ForbiddenException);
    }
    next = () =>
      Response.json({
        ...found,
        type: 'business',
        taxpayer_id: pj.taxpayerId.toJSON(),
        owner_taxpayer_id: '11144477735',
      });
    await expect(gateway.find(pj)).rejects.toBeInstanceOf(ForbiddenException);
    next = () => Response.json({ io_seller_id: 'x' });
    await expect(gateway.create(pf, options)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('distingue duplicidade, recusa e resultado incerto sem vazar o documento', async () => {
    next = () =>
      Response.json(
        { error: { category: 'duplicate_taxpayer_id', status_code: 409 } },
        { status: 400 },
      );
    expect(await gateway.create(pf, options)).toEqual({ status: 'duplicate' });
    next = () =>
      Response.json(
        { error: { category: 'not_allowed_to_use_this_resource' } },
        { status: 403 },
      );
    expect(await gateway.create(pf, options)).toEqual({ status: 'denied' });
    next = () => {
      throw new Error('Lost connection ' + found.taxpayer_id);
    };
    await expect(gateway.find(pf)).rejects.toThrow(
      /^IOPay request unavailable$/,
    );
    next = () => new Response('not JSON', { status: 502 });
    await expect(gateway.create(pf, options)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('impede confirmação simulada e chamada para ambiente ou origem incorretos', async () => {
    process.env.IOPAY_STUB = 'true';
    await expect(gateway.find(pf)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    process.env.IOPAY_STUB = 'false';
    for (const url of [
      'https://api.iopay.com.br/api/',
      'https://example.invalid/',
    ]) {
      process.env.IOPAY_API_BASE_URL = url;
      const other = new IopaySellerRegistrationGateway(new IopayClient());
      await expect(other.find(pf)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    }
    expect(requests).toHaveLength(0);
  });
});
