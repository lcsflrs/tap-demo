import {
  Field,
  InputType,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { OrderFailurePhase, OrderStatus } from '../../order/dto/order.model';

export enum FichaStatusGql {
  AWAITING_REDEEM = 'AWAITING_REDEEM',
  REDEEMED = 'REDEEMED',
  EXPIRED = 'EXPIRED',
}

registerEnumType(FichaStatusGql, {
  name: 'FichaStatus',
  description: 'Estado da ficha do checkout (ADR-016)',
});

/** Mesmos valores do DefaultPaymentMethod da wallet (ADR-017). */
export enum PaymentMethodGql {
  BALANCE = 'BALANCE',
  CARD = 'CARD',
}

registerEnumType(PaymentMethodGql, {
  name: 'PaymentMethod',
  description: 'Como a ficha será paga na leitura (ADR-017)',
});

@InputType()
export class FichaLineInput {
  @Field()
  productId: string;

  @Field(() => Int)
  quantity: number;
}

@InputType()
export class CreateFichaInput {
  @Field(() => Int)
  shopId: number;

  @Field(() => [FichaLineInput])
  items: FichaLineInput[];

  @Field(() => Int, { defaultValue: 1 })
  installments: number;

  @Field({
    description:
      'Obrigatória: a mesma chave com o mesmo carrinho devolve a mesma ficha. Gere uma nova a cada tentativa de checkout.',
  })
  idempotencyKey: string;

  @Field(() => PaymentMethodGql, {
    nullable: true,
    description:
      'Saldo (só 1 parcela) ou cartão da wallet. Ausente: cobrança pelo gateway, como antes',
  })
  paymentMethod?: PaymentMethodGql | null;

  @Field(() => String, {
    nullable: true,
    description: 'Cartão da wallet; obrigatório com CARD',
  })
  cardId?: string | null;
}

@InputType()
export class RedeemFichaInput {
  @Field({ description: 'Código lido do QR ou digitado (8 caracteres)' })
  code: string;

  @Field(() => Int, {
    description: 'Loja do balcão: ficha de outra loja é recusada',
  })
  shopId: number;
}

@ObjectType('FichaItem')
export class FichaItemModel {
  @Field()
  productId: string;

  @Field()
  productName: string;

  @Field(() => Int)
  quantity: number;

  @Field(() => Int)
  unitPriceInCents: number;
}

@ObjectType('Ficha')
export class FichaModel {
  @Field()
  id: string;

  @Field({ description: 'Código que o QR codifica' })
  code: string;

  @Field(() => Int)
  shopId: number;

  @Field(() => FichaStatusGql)
  status: FichaStatusGql;

  @Field(() => Int)
  totalInCents: number;

  @Field(() => Int)
  installments: number;

  @Field()
  expiresAt: Date;

  @Field(() => [FichaItemModel])
  items: FichaItemModel[];

  @Field(() => String, {
    nullable: true,
    description: 'Pedido criado na leitura',
  })
  orderId: string | null;

  @Field(() => String, {
    nullable: true,
    description: 'Fluxo da saga do pedido, para a subscription domainEvents',
  })
  correlationId: string | null;

  @Field(() => PaymentMethodGql, {
    nullable: true,
    description: 'Método congelado na ficha',
  })
  paymentMethod: PaymentMethodGql | null;

  @Field(() => String, { nullable: true })
  cardId: string | null;
}

@ObjectType('RedeemedFicha')
export class RedeemedFichaModel {
  @Field()
  fichaId: string;

  @Field()
  orderId: string;

  @Field()
  correlationId: string;

  @Field(() => Int)
  totalInCents: number;

  @Field({
    description:
      'A ficha já tinha sido lida: é o mesmo pedido. Em counterFicha é sempre true',
  })
  alreadyRedeemed: boolean;

  @Field(() => [FichaItemModel], { description: 'O que o balcão entrega' })
  items: FichaItemModel[];

  @Field(() => OrderStatus, {
    description: 'Estado do pedido agora: entregar só em COMPLETED',
  })
  orderStatus: OrderStatus;

  @Field(() => OrderFailurePhase, { nullable: true })
  failurePhase: OrderFailurePhase | null;

  @Field(() => String, { nullable: true })
  failureReason: string | null;
}
