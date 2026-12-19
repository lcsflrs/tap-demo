import { useEffect } from "react";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/features/auth/model/auth.store";
import { usePaymentStore } from "@/features/payment/model/payment.store";
import { useCartStore } from "@/features/cart/model/cart.store";
import { useCatalogStore } from "@/entities/product/model/catalog.store";
import { useShopStore } from "@/entities/shop/model/shop.store";
import { ROUTES, navigateHash } from "@/app/routing/use-hash-route";
import { QRCode } from "@/features/checkout/ui/QRCode";
import { PaymentInfoCard } from "@/features/checkout/ui/PaymentInfoCard";
import { PaymentInfoBalance } from "@/features/checkout/ui/PaymentInfoBalance";
import { shownPaymentMethod } from "@/features/checkout/lib/shown-payment-method";
import { CheckoutProductCard } from "@/features/checkout/ui/CheckoutProductCard";
import { useFichaStore } from "@/features/ficha/model/ficha.store";
import { useFichaTracking } from "@/features/ficha/model/use-ficha-tracking";
import { formatFichaCode } from "@/features/ficha/lib/ficha-code";
import type { PurchaseKind } from "@/features/ficha/lib/purchase-state";

// Chave do histórico local do checkout legado: sai com o socket.io (US-30b).
const LEGACY_HISTORY_KEY = "purchaseHistory";

function shopIdForBack(): number | null {
  const shopId =
    useShopStore.getState().actualShopId ??
    Number(localStorage.getItem("actual-shop-id"));
  return shopId || null;
}

function goToCatalog(clear: boolean) {
  const shopId = shopIdForBack();
  if (!shopId) {
    navigateHash(ROUTES.cadastrar);
    return;
  }
  const route = ROUTES.catalog(String(shopId));
  navigateHash(clear ? `${route}?clear=true` : route);
}

const BADGE: Record<PurchaseKind, string> = {
  "awaiting-redeem": "bg-sky-100 text-sky-800",
  processing: "bg-amber-100 text-amber-800",
  slow: "bg-amber-100 text-amber-800",
  completed: "bg-green-100 text-green-800",
  failed: "bg-red-100 text-red-800",
  expired: "bg-gray-300 text-gray-800",
};

function qrAnimationOf(kind: PurchaseKind | undefined) {
  if (kind === "processing" || kind === "slow") return "processing" as const;
  if (kind === "completed") return "success" as const;
  return "idle" as const;
}

/** Ficha com QR e acompanhamento da compra (US-30b, ADR-016). */
export function CheckoutPage() {
  const fichaId = useFichaStore((s) => s.fichaId);

  useEffect(() => {
    localStorage.removeItem(LEGACY_HISTORY_KEY);
  }, []);

  useEffect(() => {
    // Sem ficha ativa não há o que mostrar. A ficha só sai quando o cliente
    // dispensa o resultado, então o resultado final nunca some sozinho.
    if (!fichaId) goToCatalog(false);
  }, [fichaId]);

  if (!fichaId) return null;
  return <FichaView key={fichaId} fichaId={fichaId} />;
}

function FichaView({ fichaId }: { fichaId: string }) {
  const { ficha, order, state, stopped } = useFichaTracking(fichaId);
  const defaultPaymentMethod = usePaymentStore((s) => s.defaultPaymentMethod);
  const getById = useCatalogStore((s) => s.getById);
  const clearSession = useAuthStore((s) => s.clearSession);

  useEffect(() => {
    if (stopped === "not-found") useFichaStore.getState().dismiss();
    if (stopped === "auth") clearSession();
  }, [stopped, clearSession]);

  function handleBack() {
    // Compra concluída: voltar é o mesmo que "Voltar ao catálogo".
    if (state?.kind === "completed") {
      handleDone();
      return;
    }
    // Voltar não descarta a ficha: ela segue válida até ser lida ou expirar.
    goToCatalog(false);
  }

  function handleDone() {
    useFichaStore.getState().dismiss();
    useCartStore.getState().clear();
    goToCatalog(true);
  }

  function handleRetry() {
    if (ficha) {
      useCartStore.getState().replace(
        ficha.items.map(({ productId, quantity }) => ({ productId, quantity })),
      );
    }
    useFichaStore.getState().dismiss();
    goToCatalog(false);
  }

  if (stopped === "auth") {
    return (
      <p className="p-6 text-center text-gray-700">
        Sessão expirada. Entre de novo para ver a sua ficha.
      </p>
    );
  }

  const kind = state?.kind;
  const showQr = kind === "awaiting-redeem";

  return (
    <div className="relative min-h-svh bg-gray-200 pb-8">
      <header className="flex items-center px-2 py-2">
        <button
          type="button"
          onClick={handleBack}
          className="flex items-center gap-1 p-2 text-gray-800"
          aria-label="Voltar"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
      </header>

      <div className="mt-1 flex flex-col items-center px-6">
        {state ? (
          <div
            role="status"
            aria-live="polite"
            className={cn(
              "w-full rounded-md px-4 py-3 text-center",
              BADGE[state.kind],
            )}
          >
            <p className="!m-0 font-semibold">{state.message}</p>
            {state.detail ? (
              <p className="!m-0 mt-1 text-xs opacity-80">{state.detail}</p>
            ) : null}
          </div>
        ) : (
          <p className="text-gray-600">Carregando a ficha…</p>
        )}

        {ficha && (showQr || kind === "processing" || kind === "slow") ? (
          <div className="mt-4 flex flex-col items-center rounded-sm bg-white p-4">
            <QRCode
              data={ficha.code}
              className={cn("h-[160px] w-[160px]", !showQr && "opacity-40")}
              animationTrigger={qrAnimationOf(kind)}
            />
            <span className="mt-3 font-mono text-2xl tracking-widest text-gray-800">
              {formatFichaCode(ficha.code)}
            </span>
            {showQr ? (
              <span className="mt-1 text-xs text-gray-500">
                Válida até{" "}
                {new Date(ficha.expiresAt).toLocaleString("pt-BR", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </span>
            ) : null}
          </div>
        ) : null}

        {state?.terminal ? (
          <div className="mt-4 flex w-full flex-col gap-2">
            {kind === "completed" ? (
              <button
                type="button"
                onClick={handleDone}
                className="w-full rounded-md bg-gray-900 py-3 font-semibold text-white"
              >
                Voltar ao catálogo
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="w-full rounded-md bg-gray-900 py-3 font-semibold text-white"
                >
                  Tentar de novo
                </button>
                <button
                  type="button"
                  onClick={handleDone}
                  className="w-full rounded-md py-2 font-semibold text-gray-800"
                >
                  Desistir desta compra
                </button>
              </>
            )}
          </div>
        ) : null}

        {ficha ? (
          shownPaymentMethod(ficha.paymentMethod, defaultPaymentMethod) ===
          "balance" ? (
            <PaymentInfoBalance
              totalInCents={ficha.totalInCents}
              fichaStatus={ficha.status}
              orderStatus={order?.status ?? null}
            />
          ) : (
            <PaymentInfoCard
              totalInCents={ficha.totalInCents}
              installments={ficha.installments}
              cardId={ficha.cardId}
            />
          )
        ) : null}

        <div className="mt-4 h-0.5 w-full bg-gray-300" />
      </div>

      <div className="mt-4 flex w-full flex-col gap-4 px-6 pb-8">
        <h3 className="!m-0 text-lg !font-bold !text-gray-800">
          Seus produtos
        </h3>
        {ficha?.items.map((item) => {
          const product = getById(item.productId);
          return (
            <CheckoutProductCard
              key={item.productId}
              name={item.productName}
              detail={
                product ? `${product.categoryId} — ${product.dose}` : null
              }
              quantity={item.quantity}
              unitPriceInCents={item.unitPriceInCents}
            />
          );
        })}
      </div>
    </div>
  );
}
