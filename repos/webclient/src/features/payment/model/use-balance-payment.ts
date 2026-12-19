import { useCallback } from "react";
import { useApolloClient } from "@apollo/client/react";
import { toast } from "@/shared/lib/toast";
import { useAuthStore } from "@/features/auth/model/auth.store";
import { usePaymentStore } from "@/features/payment/model/payment.store";
import { useCartTotals } from "@/features/payment/model/use-cart-totals";
import { useShopStore } from "@/entities/shop/model/shop.store";
import { fetchWalletInfo } from "@/features/payment/api/wallet.client";
import {
  currentCart,
  useCreateFicha,
} from "@/features/ficha/model/use-create-ficha";
import {
  createFichaErrorMessage,
  fichaErrorKind,
} from "@/features/ficha/lib/ficha-errors";
import { ROUTES, navigateHash } from "@/app/routing/use-hash-route";

export function useBalancePayment() {
  const token = useAuthStore((s) => s.session?.token);
  const actualShopId = useShopStore((s) => s.actualShopId);
  const { totalProductPriceInCents } = useCartTotals();
  const { createFicha } = useCreateFicha();
  const clearSession = useAuthStore((s) => s.clearSession);
  const setModalContent = usePaymentStore((s) => s.setModalContent);
  const openModal = usePaymentStore((s) => s.openModal);
  const setDefaultPaymentMethod = usePaymentStore(
    (s) => s.setDefaultPaymentMethod,
  );
  const client = useApolloClient();

  const handleBalancePayment = useCallback(async () => {
    if (!token) {
      toast.error("Sessão inválida. Faça login novamente.");
      return;
    }
    if (!actualShopId) {
      toast.error("Loja inválida.");
      return;
    }

    try {
      const wallet = await fetchWalletInfo(client);
      setDefaultPaymentMethod(
        wallet.defaultPaymentMethod === "balance" ||
          wallet.defaultPaymentMethod === "card"
          ? wallet.defaultPaymentMethod
          : "balance",
      );

      if (wallet.balance >= totalProductPriceInCents) {
        await createFicha(
          currentCart(actualShopId, 1, { paymentMethod: "BALANCE" }),
        );
        setDefaultPaymentMethod("balance");
        navigateHash(ROUTES.checkout);
      } else {
        setModalContent("insufficient-balance");
        openModal("insufficient-balance");
      }
    } catch (error: unknown) {
      console.error(error);
      const kind = fichaErrorKind(error);
      if (kind === "UNAUTHENTICATED") clearSession();
      toast.error(createFichaErrorMessage(kind));
    }
  }, [
    client,
    token,
    actualShopId,
    totalProductPriceInCents,
    setModalContent,
    openModal,
    createFicha,
    clearSession,
    setDefaultPaymentMethod,
  ]);

  return { handleBalancePayment };
}
