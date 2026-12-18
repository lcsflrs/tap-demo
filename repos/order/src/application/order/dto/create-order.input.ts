import { Field, InputType, Int } from '@nestjs/graphql';

/** Legado (US-22): só `id` é usado, como fallback de `productId`. */
@InputType()
export class ShopProductInput {
  @Field()
  id: string;

  @Field({ nullable: true })
  name?: string | null;

  @Field(() => Int, { nullable: true })
  shopId?: number | null;

  @Field(() => Int, { nullable: true })
  priceInCents?: number | null;
}

@InputType()
export class OrderItemInput {
  /** Produto do catálogo do inventory; nome e preço vêm de lá (ADR-011). */
  @Field({ nullable: true })
  productId?: string | null;

  @Field(() => ShopProductInput, {
    nullable: true,
    deprecationReason: 'Use productId; nome e preço vêm do catálogo',
  })
  shopProduct?: ShopProductInput | null;

  @Field(() => Int)
  quantity: number;

  @Field(() => Int, {
    nullable: true,
    deprecationReason: 'Ignorado: o preço vem do catálogo',
  })
  productPriceInCents?: number | null;
}

@InputType()
export class CreateOrderInput {
  @Field(() => Int)
  customerId: number;

  @Field(() => Int)
  shopId: number;

  @Field(() => [OrderItemInput])
  items: OrderItemInput[];

  @Field(() => Int)
  installments: number;

  @Field({
    nullable: true,
    description:
      'Chave de idempotência gerada pelo cliente (UUID). Repetir a chave devolve o mesmo pedido.',
  })
  idempotencyKey?: string;
}
