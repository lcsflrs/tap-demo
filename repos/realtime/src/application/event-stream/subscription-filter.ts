import type { DomainEventStreamItem } from './stream-item';

export enum DomainEventScope {
  MINE = 'MINE',
  ALL = 'ALL',
}

export type DomainEventVariables = {
  scope?: DomainEventScope | null;
  correlationId?: string | null;
  eventTypes?: string[] | null;
  producers?: string[] | null;
};

/**
 * Decide se o evento vai ao assinante (ADR-013). Fora do `ALL`, só eventos
 * com dono igual ao `customerId` da conexão; sem dono ou sem usuário, nada.
 * Os filtros opcionais só estreitam.
 */
export function matchesSubscription(
  item: DomainEventStreamItem,
  variables: DomainEventVariables,
  customerId: number | null | undefined,
): boolean {
  const evt = item.domainEvents;
  if (variables.scope !== DomainEventScope.ALL) {
    if (
      typeof customerId !== 'number' ||
      item.ownerCustomerId === null ||
      item.ownerCustomerId !== customerId
    ) {
      return false;
    }
  }
  if (
    variables.correlationId &&
    evt.correlationId !== variables.correlationId
  ) {
    return false;
  }
  if (
    variables.eventTypes?.length &&
    !variables.eventTypes.includes(evt.eventType)
  ) {
    return false;
  }
  if (
    variables.producers?.length &&
    !variables.producers.includes(evt.producer)
  ) {
    return false;
  }
  return true;
}

/** Visão do assinante: completa no `ALL`; redigida e sem metadata no `MINE`. */
export function viewForScope(
  item: DomainEventStreamItem,
  scope: DomainEventScope | null | undefined,
) {
  if (scope === DomainEventScope.ALL) return item.domainEvents;
  return {
    ...item.domainEvents,
    payloadJson: item.clientPayloadJson,
    metadataJson: null,
  };
}
