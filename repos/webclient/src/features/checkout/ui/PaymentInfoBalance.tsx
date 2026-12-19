import { useEffect, useRef, useState } from "react";
import { toast } from "@/shared/lib/toast";
import { formatCents } from "@/shared/lib/format";
import { useApolloClient } from "@apollo/client/react";
import { fetchWalletInfo } from "@/features/payment/api/wallet.client";
import { useAuthStore } from "@/features/auth/model/auth.store";
import { projectedBalance } from "@/features/checkout/lib/shown-payment-method";
import type { FichaStatus, OrderStatus } from "@/features/ficha/model/types";

type Props = {
  /** Total congelado na ficha (ADR-016). */
  totalInCents: number;
  fichaStatus: FichaStatus;
  /** Muda quando o pedido muda de estado: o saldo é lido de novo. */
  orderStatus: OrderStatus | null;
};

export function PaymentInfoBalance({
  totalInCents,
  fichaStatus,
  orderStatus,
}: Props) {
  const token = useAuthStore((s) => s.session?.token);
  const totalProductPriceInCents = totalInCents;
  const totalProductPriceFormatted = formatCents(totalInCents);
  const [balanceInCents, setBalanceInCents] = useState<number | null>(null);
  const client = useApolloClient();
  const loaded = useRef(false);

  useEffect(() => {
    if (!token) return;
    // Resposta de uma leitura anterior não sobrescreve a mais nova.
    let cancelled = false;
    // Saldo real da wallet no payment, pelo gateway (ADR-017).
    fetchWalletInfo(client)
      .then((r) => {
        if (cancelled) return;
        loaded.current = true;
        setBalanceInCents(r.balance);
      })
      .catch(() => {
        // Falha ao reler mantém o último saldo bom, sem outro aviso.
        if (cancelled || loaded.current) return;
        setBalanceInCents(0);
        toast.error("Não foi possível carregar seu saldo.");
      });
    return () => {
      cancelled = true;
    };
  }, [token, client, fichaStatus, orderStatus]);

  const remaining = projectedBalance(
    balanceInCents,
    totalProductPriceInCents,
    fichaStatus,
  );

  return (
    <div className="mt-4 w-full rounded-lg bg-white p-4 shadow-sm">
      <div className="flex w-full flex-col gap-2.5">
        <div className="flex w-full flex-row items-center justify-between">
          <span className="text-sm text-gray-600">Saldo atual</span>
          <span className="text-base font-medium text-success">
            {balanceInCents !== null
              ? formatCents(balanceInCents)
              : "Carregando..."}
          </span>
        </div>
        <div className="mt-1 flex w-full flex-row items-center justify-between">
          <span className="text-sm text-gray-600">Pedido atual</span>
          <span className="text-base font-semibold text-gray-800">
            {totalProductPriceFormatted}
          </span>
        </div>
        {fichaStatus === "AWAITING_REDEEM" ? (
          <>
            <div className="my-1 flex justify-center">
              <div className="h-px w-32 rounded-sm bg-gray-300" />
            </div>
            <div className="mb-1 flex w-full flex-row items-center justify-between">
              <span className="text-sm text-gray-600">
                Saldo após leitura da ficha
              </span>
              <span className="font-semibold text-gray-600">
                {remaining !== null ? formatCents(remaining) : "..."}
              </span>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
