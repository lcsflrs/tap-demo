import { DomainEventModel } from './dto/domain-event.model';

/**
 * O que circula no PubSub: o evento completo (modo monitor), o dono resolvido
 * na ingestão e o payload já redigido para o modo cliente (ADR-013).
 */
export type DomainEventStreamItem = {
  domainEvents: DomainEventModel;
  ownerCustomerId: number | null;
  clientPayloadJson: string;
};
