import { cartSignature } from "../lib/cart-signature";
import type { FichaStore } from "./ficha.store";
import type { Ficha, FichaCart, PaymentMethod } from "./types";

export type CreateFichaVariables = {
  shopId: number;
  installments: number;
  idempotencyKey: string;
  items: { productId: string; quantity: number }[];
  paymentMethod?: PaymentMethod;
  cardId?: string;
};

export type FichaCreatorDeps = {
  mutate: (input: CreateFichaVariables) => Promise<Ficha>;
  store: FichaStore;
  now?: () => number;
};

/**
 * Gera a ficha do carrinho (ADR-016). Mesma assinatura usa a mesma chave, e
 * uma chamada em voo é compartilhada: duplo clique e retry devolvem a mesma
 * ficha. Se a chave devolver uma ficha expirada, troca a chave e tenta uma vez.
 */
export function makeFichaCreator(deps: FichaCreatorDeps) {
  const now = deps.now ?? Date.now;
  const inflight = new Map<string, Promise<Ficha>>();

  async function attempt(cart: FichaCart, signature: string): Promise<Ficha> {
    const items = cart.lines
      .filter((line) => line.quantity > 0)
      .map(({ productId, quantity }) => ({ productId, quantity }));
    const call = () =>
      deps.mutate({
        shopId: cart.shopId,
        installments: cart.installments,
        idempotencyKey: deps.store.getState().keyFor(signature, now()),
        items,
        ...(cart.paymentMethod ? { paymentMethod: cart.paymentMethod } : {}),
        ...(cart.cardId ? { cardId: cart.cardId } : {}),
      });

    let ficha = await call();
    // A chave devolve a ficha no estado em que estiver (ADR-016). Lida e
    // ainda ativa: a compra está em andamento, o cliente volta a acompanhá-la
    // (uma ficha nova aqui poderia ser lida e cobrada de novo). Expirada, ou
    // lida e já fora do acompanhamento: o mesmo carrinho é compra nova.
    const stillTracked =
      ficha.status === "REDEEMED" &&
      ficha.id === deps.store.getState().fichaId;
    if (ficha.status !== "AWAITING_REDEEM" && !stillTracked) {
      deps.store.getState().forgetKey();
      ficha = await call();
    }
    deps.store.getState().setActiveFicha(ficha.id);
    return ficha;
  }

  return function createFicha(cart: FichaCart): Promise<Ficha> {
    const signature = cartSignature(cart);
    const running = inflight.get(signature);
    if (running) return running;
    const promise = attempt(cart, signature).finally(() =>
      inflight.delete(signature),
    );
    inflight.set(signature, promise);
    return promise;
  };
}
