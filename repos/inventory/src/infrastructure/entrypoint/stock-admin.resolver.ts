import {
  Args,
  Context,
  Field,
  InputType,
  Int,
  Mutation,
  ObjectType,
  Resolver,
} from '@nestjs/graphql';
import { CommandBus } from '@nestjs/cqrs';
import {
  AdjustStockCommand,
  AdjustStockResult,
} from 'src/application/inventory/commands/adjust-stock.handler';
import {
  ADMIN_TOKEN_HEADER,
  InventoryAdminToken,
} from '../auth/inventory-admin-token';

@InputType()
export class AdjustStockInput {
  @Field(() => Int)
  shopId!: number;

  @Field()
  productId!: string;

  @Field(() => Int, { description: 'Entrada (> 0) ou saída (< 0) de estoque' })
  delta!: number;

  @Field({ description: 'Motivo do ajuste (1..200 caracteres)' })
  reason!: string;

  @Field({
    description:
      'Chave do cliente: repetir a mesma chave não aplica o ajuste de novo (janela de RETENTION_PROCESSED_INBOUND_DAYS, 14 dias por padrão)',
  })
  idempotencyKey!: string;
}

@ObjectType()
export class StockLevel {
  @Field(() => Int)
  shopId!: number;

  @Field()
  productId!: string;

  @Field(() => Int)
  onHand!: number;

  @Field(() => Int)
  reserved!: number;

  @Field(() => Int)
  available!: number;

  @Field({ description: 'false quando a chave já tinha sido usada' })
  applied!: boolean;
}

type GraphqlContext = {
  req?: { headers?: Record<string, string | string[] | undefined> };
};

/** Entrada e ajuste de estoque (US-29, ADR-014). Não exposto pelo gateway. */
@Resolver()
export class StockAdminResolver {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly adminToken: InventoryAdminToken,
  ) {}

  @Mutation(() => StockLevel, {
    description: `Ajusta o estoque; exige o header ${ADMIN_TOKEN_HEADER}`,
  })
  adjustStock(
    @Args('input') input: AdjustStockInput,
    @Context() context: GraphqlContext,
  ): Promise<AdjustStockResult> {
    this.adminToken.assertAuthorized(
      context.req?.headers?.[ADMIN_TOKEN_HEADER],
    );
    return this.commandBus.execute(
      new AdjustStockCommand(
        input.shopId,
        input.productId,
        input.delta,
        input.reason,
        input.idempotencyKey,
        'admin-token',
      ),
    );
  }
}
