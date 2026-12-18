import type { CreateOrderInput, OrderFormPayload } from "@/entities/order/model/types";

export function mapOrderFormToCreateInput(
  form: OrderFormPayload,
): CreateOrderInput {
  return {
    shopId: form.shopId,
    installments: form.installments,
    items: form.items.map((row) => ({
      shopProduct: { ...row.shopProduct },
      quantity: row.quantity,
      productPriceInCents: row.productPriceInCents,
    })),
  };
}
