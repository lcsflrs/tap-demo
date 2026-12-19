import { gql } from "@apollo/client";

const FICHA_FIELDS = gql`
  fragment FichaFields on Ficha {
    id
    code
    shopId
    status
    totalInCents
    installments
    expiresAt
    orderId
    correlationId
    paymentMethod
    cardId
    items {
      productId
      productName
      quantity
      unitPriceInCents
    }
  }
`;

const COUNTER_FIELDS = gql`
  fragment CounterFields on RedeemedFicha {
    fichaId
    orderId
    correlationId
    totalInCents
    alreadyRedeemed
    orderStatus
    failurePhase
    failureReason
    items {
      productId
      productName
      quantity
      unitPriceInCents
    }
  }
`;

/** Ficha do checkout (ADR-016): itens e preço congelados; o dono é o do token. */
export const CREATE_FICHA = gql`
  ${FICHA_FIELDS}
  mutation CreateFicha($input: CreateFichaInput!) {
    createFicha(input: $input) {
      ...FichaFields
    }
  }
`;

export const FICHA = gql`
  ${FICHA_FIELDS}
  query Ficha($id: String!) {
    ficha(id: $id) {
      ...FichaFields
    }
  }
`;

export const ORDER_STATUS = gql`
  query OrderStatus($id: String!) {
    orderById(id: $id) {
      id
      status
      failurePhase
      failureReason
    }
  }
`;

/** Eventos do próprio cliente (realtime, ADR-013); só aceleram a consulta. */
export const MY_DOMAIN_EVENTS = gql`
  subscription MyDomainEvents($correlationId: String) {
    domainEvents(scope: MINE, correlationId: $correlationId) {
      eventId
      eventType
      correlationId
    }
  }
`;

/** Leitura no balcão: só operador. */
export const REDEEM_FICHA = gql`
  ${COUNTER_FIELDS}
  mutation RedeemFicha($input: RedeemFichaInput!) {
    redeemFicha(input: $input) {
      ...CounterFields
    }
  }
`;

/** Consulta do balcão, só leitura: só operador. */
export const COUNTER_FICHA = gql`
  ${COUNTER_FIELDS}
  query CounterFicha($input: RedeemFichaInput!) {
    counterFicha(input: $input) {
      ...CounterFields
    }
  }
`;
