import { SellerAddress, SellerProfile } from 'src/domain/model/seller-profile';
import { SellerRegistrationOptions } from 'src/domain/repositories/seller-registration.gateway';

function address(input: SellerAddress) {
  return {
    line1: input.line1,
    line2: input.line2,
    line3: input.line3,
    neighborhood: input.neighborhood,
    city: input.city,
    state: input.state,
    zip_code: input.zipCode.slice(0, 5) + '-' + input.zipCode.slice(5),
    country_code: 'BR',
  };
}

function phone(digits: string): string {
  return '(' + digits.slice(0, 2) + ')' + digits.slice(2);
}

export function mapSellerCreation(
  profile: SellerProfile,
  options: SellerRegistrationOptions,
) {
  const { owner, business } = profile;
  const common = {
    mcc: options.mcc,
    statement_descriptor: options.statementDescriptor,
    revenue: profile.revenue.value / 100,
    send_welcome_email: false,
  };
  const person = {
    first_name: owner.firstName,
    last_name: owner.lastName,
    email: owner.email,
    phone_number: phone(owner.phoneNumber),
    cpf: owner.cpf,
    birthdate: owner.birthdate,
  };
  if (!business) {
    return { ...common, ...person, address: address(owner.address) };
  }
  return {
    ...common,
    business: {
      name: business.name,
      email: business.email,
      phone_number: phone(business.phoneNumber),
      cnpj: business.cnpj,
      opening_date: business.openingDate,
      website: business.website,
    },
    owner: person,
    owner_address: address(owner.address),
    business_address: address(business.address),
  };
}
