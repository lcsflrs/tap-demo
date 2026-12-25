import { Cents, Id } from '@tap/kernel/domain';

export type SellerAddress = {
  line1: string;
  line2: number;
  line3?: string;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
};

type Contact = {
  email: string;
  phoneNumber: string;
  address: SellerAddress;
};

type Owner = Contact & {
  firstName: string;
  lastName: string;
  cpf: string;
  birthdate: string;
};

type Business = Contact & {
  name: string;
  cnpj: string;
  openingDate: string;
  website?: string;
};

export type SellerProfileInput = {
  revenueInCents: number;
  owner: Owner;
} & ({ type: 'PF'; business?: never } | { type: 'PJ'; business: Business });

export class SellerProfile {
  private constructor(
    readonly owner: Owner,
    readonly business: Business | undefined,
    readonly revenue: Cents,
  ) {}

  get taxpayerId(): Id {
    return new Id(this.business?.cnpj ?? this.owner.cpf);
  }

  static create(input: SellerProfileInput): SellerProfile {
    if (!input || !['PF', 'PJ'].includes(input.type) || !input.owner) {
      throw new Error('Seller type and owner are required');
    }
    if (input.type === 'PF' ? input.business !== undefined : !input.business) {
      throw new Error('Seller business details must match seller type');
    }
    if (
      !Number.isSafeInteger(input.revenueInCents) ||
      input.revenueInCents < 0
    ) {
      throw new Error('Invalid estimated revenue');
    }

    const pf = input.type === 'PF';
    const owner: Owner = {
      firstName: text(input.owner.firstName, 100),
      lastName: text(input.owner.lastName, pf ? 65 : 100),
      cpf: documentNumber(input.owner.cpf, 'PF'),
      birthdate: date(input.owner.birthdate),
      ...contact(input.owner, pf ? 40 : 100),
    };
    if ((owner.firstName + ' ' + owner.lastName).length > 120) {
      throw new Error('Seller name is too long');
    }
    const business = input.business;
    return new SellerProfile(
      owner,
      business
        ? {
            name: text(business.name, 120, 2),
            cnpj: documentNumber(business.cnpj, 'PJ'),
            openingDate: date(business.openingDate),
            website:
              business.website === undefined
                ? undefined
                : text(business.website, 100),
            ...contact(business, 40),
          }
        : undefined,
      Cents.create(input.revenueInCents),
    );
  }
}

function text(value: string, max: number, min = 1): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length < min || result.length > max) {
    throw new Error('Missing or invalid seller field');
  }
  return result;
}

function documentNumber(value: string, type: 'PF' | 'PJ'): string {
  const digits = text(value, 18).replace(/[./-]/g, '');
  const size = type === 'PF' ? 11 : 14;
  if (
    digits.length !== size ||
    !/^\d+$/.test(digits) ||
    /^(\d)\1+$/.test(digits)
  ) {
    throw new Error('Invalid seller document');
  }
  for (const end of [size - 2, size - 1]) {
    let sum = 0;
    for (let i = 0; i < end; i++) {
      const weight = type === 'PF' ? end + 1 - i : ((end - 1 - i) % 8) + 2;
      sum += Number(digits[i]) * weight;
    }
    const check = (sum * 10) % 11;
    if (check % 10 !== Number(digits[end]))
      throw new Error('Invalid seller document');
  }
  return digits;
}

function date(value: string): string {
  const result = text(value, 10);
  const parsed = new Date(result);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(result) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== result ||
    parsed.getTime() > Date.now()
  ) {
    throw new Error('Invalid seller date');
  }
  return result;
}

function contact(input: Contact, emailLimit: number): Contact {
  const email = text(input.email, emailLimit);
  const phoneNumber = text(input.phoneNumber, 18).replace(/[()\s-]/g, '');
  const addr = input.address;
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !/^\d{10,11}$/.test(phoneNumber)
  ) {
    throw new Error('Invalid seller contact');
  }
  if (
    !addr ||
    !Number.isInteger(addr.line2) ||
    addr.line2 < 0 ||
    addr.line2 > 9999999999
  ) {
    throw new Error('Invalid seller address');
  }
  const zipCode = text(addr.zipCode, 9).replace('-', '');
  const state = text(addr.state, 2).toUpperCase();
  if (!/^\d{8}$/.test(zipCode) || !/^[A-Z]{2}$/.test(state)) {
    throw new Error('Invalid seller address');
  }
  return {
    email,
    phoneNumber,
    address: {
      line1: text(addr.line1, 100, 5),
      line2: addr.line2,
      line3: addr.line3 === undefined ? undefined : text(addr.line3, 100),
      neighborhood: text(addr.neighborhood, 40),
      city: text(addr.city, 40),
      state,
      zipCode,
    },
  };
}
