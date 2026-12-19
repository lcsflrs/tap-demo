import { useCallback, useState } from "react";
import type { ApolloClient } from "@apollo/client";
import { useApolloClient } from "@apollo/client/react";
import { useCartStore } from "@/features/cart/model/cart.store";
import { CREATE_FICHA } from "../api/ficha.graphql";
import { makeFichaCreator } from "./create-ficha";
import { useFichaStore } from "./ficha.store";
import type { Ficha, FichaCart } from "./types";

type Creator = ReturnType<typeof makeFichaCreator>;

// Um criador por cliente: a chamada em voo é compartilhada entre telas.
const creators = new WeakMap<ApolloClient, Creator>();

function creatorFor(client: ApolloClient): Creator {
  let creator = creators.get(client);
  if (!creator) {
    creator = makeFichaCreator({
      store: useFichaStore,
      mutate: async (input) => {
        const { data } = await client.mutate<{ createFicha: Ficha }>({
          mutation: CREATE_FICHA,
          variables: { input },
        });
        if (!data) throw new Error("createFicha sem resposta");
        return data.createFicha;
      },
    });
    creators.set(client, creator);
  }
  return creator;
}

/** Carrinho atual como entrada da ficha. */
export function currentCart(
  shopId: number,
  installments: number,
  payment?: Pick<FichaCart, "paymentMethod" | "cardId">,
): FichaCart {
  return {
    shopId,
    installments,
    ...payment,
    lines: Object.values(useCartStore.getState().items).map((line) => ({
      productId: line.productId,
      quantity: line.quantity,
    })),
  };
}

/** Gera a ficha do carrinho (ADR-016); duplo clique devolve a mesma. */
export function useCreateFicha() {
  const client = useApolloClient();
  const [pending, setPending] = useState(false);

  const createFicha = useCallback(
    async (cart: FichaCart): Promise<Ficha> => {
      setPending(true);
      try {
        return await creatorFor(client)(cart);
      } finally {
        setPending(false);
      }
    },
    [client],
  );

  return { createFicha, pending };
}
