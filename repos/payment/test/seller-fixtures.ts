import type { SellerProfileInput } from '../src/domain/model/seller-profile';
import type { SellerRegistrationOptions } from '../src/domain/repositories/seller-registration.gateway';

const address = {
  line1: 'Rua de Teste',
  line2: 100,
  neighborhood: 'Centro',
  city: 'Salvador',
  state: 'ba',
  zipCode: '40000-000',
};

export function individual(cpf = '529.982.247-25') {
  return {
    type: 'PF',
    mcc: 5499,
    statementDescriptor: 'BAR TESTE',
    revenueInCents: 123456,
    owner: {
      firstName: 'Nome',
      lastName: 'Teste',
      cpf,
      birthdate: '1990-01-01',
      email: 'pf@example.invalid',
      phoneNumber: '(71)90000-0000',
      address,
    },
  } satisfies SellerProfileInput & SellerRegistrationOptions;
}

export function business() {
  return {
    ...individual(),
    type: 'PJ',
    business: {
      name: 'Empresa Teste',
      cnpj: '11.222.333/0001-81',
      openingDate: '2019-01-01',
      email: 'pj@example.invalid',
      phoneNumber: '7133333333',
      address: { ...address, line2: 222 },
    },
  } satisfies SellerProfileInput & SellerRegistrationOptions;
}
