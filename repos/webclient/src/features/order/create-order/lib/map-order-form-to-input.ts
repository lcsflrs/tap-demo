import type { CreateOrderInput, OrderFormPayload } from "@/entities/order/model/types";

export function mapOrderFormToCreateInput(
  form: OrderFormPayload,
): CreateOrderInput {
  return {
    shopId: form.shopId,
    installments: form.installments,
    // Só produto e quantidade: o backend usa o preço do catálogo (US-22).
    items: form.items.map((row) => ({
      productId: row.shopProduct.id,
      quantity: row.quantity,
    })),
  };
}
