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
  @Field({
    nullable: true,
    description:
      'Produto do catálogo; nome e preço são resolvidos no backend (US-22)',
  })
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
  /**
   * Obsoleto (US-21): o dono vem do token. Se vier, tem de ser igual ao do
   * token; senão o gateway responde 403.
   */
  @Field(() => Int, {
    nullable: true,
    deprecationReason: 'O dono do pedido vem do token de acesso',
  })
  customerId?: number | null;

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
