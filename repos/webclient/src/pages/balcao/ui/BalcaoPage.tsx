import { useEffect, useRef, useState, type FormEvent } from "react";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/features/auth/model/auth.store";
import { useSignedIn } from "@/features/auth/model/use-signed-in";
import {
  canScanQr,
  scanErrorMessage,
  startQrScan,
} from "@/features/counter/lib/qr-scanner";
import {
  COUNTER_SHOP_KEY,
  parseShopId,
  readCounterShop,
} from "@/features/counter/lib/counter-shop";
import { useCounterFicha } from "@/features/counter/model/use-counter-ficha";
import { formatFichaCode } from "@/features/ficha/lib/ficha-code";
import type { CounterFicha } from "@/features/ficha/model/types";
import { formatCents } from "@/shared/lib/format";

/** Tela de balcão (US-30b, ADR-016): só para o operador do Bar. */
export function BalcaoPage() {
  const signedIn = useSignedIn();
  const operator = useAuthStore((s) => s.session?.user.operator === true);
  const openSignIn = useAuthStore((s) => s.openSignIn);
  const clearSession = useAuthStore((s) => s.clearSession);
  const [shopId, setShopId] = useState<number | null>(() =>
    typeof window === "undefined" ? null : readCounterShop(localStorage),
  );
  const [shopInput, setShopInput] = useState(shopId ? String(shopId) : "");

  if (!signedIn) {
    return (
      <Shell>
        <p role="status">
          Entre com a conta de operador para ler as fichas.{" "}
          <button type="button" className="underline" onClick={openSignIn}>
            Entrar
          </button>
        </p>
      </Shell>
    );
  }

  if (!operator) {
    return (
      <Shell>
        <p role="status">
          Acesso só para operador do balcão. Se você é operador, saia e entre
          de novo para atualizar a sessão.{" "}
          <button type="button" className="underline" onClick={clearSession}>
            Sair
          </button>
        </p>
      </Shell>
    );
  }

  function saveShop(event: FormEvent) {
    event.preventDefault();
    const parsed = parseShopId(shopInput);
    if (!parsed) return;
    localStorage.setItem(COUNTER_SHOP_KEY, String(parsed));
    setShopId(parsed);
  }

  return (
    <Shell>
      <form onSubmit={saveShop} className="flex items-end gap-2">
        <label className="flex flex-col text-sm text-gray-700">
          Loja do balcão
          <input
            inputMode="numeric"
            value={shopInput}
            onChange={(e) => setShopInput(e.target.value)}
            className="mt-1 w-28 rounded border border-gray-400 bg-white px-2 py-1"
          />
        </label>
        <button
          type="submit"
          disabled={!parseShopId(shopInput)}
          className="rounded bg-gray-800 px-3 py-1.5 text-white disabled:opacity-40"
        >
          Usar
        </button>
      </form>

      {shopId ? (
        <Counter key={shopId} shopId={shopId} />
      ) : (
        <p className="mt-4 text-gray-700">
          Informe a loja do balcão para ler fichas.
        </p>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-svh w-full max-w-md flex-col gap-4 bg-gray-100 p-6 text-gray-900">
      <h1 className="!m-0 text-2xl font-bold">Balcão</h1>
      {children}
    </div>
  );
}

function Counter({ shopId }: { shopId: number }) {
  const { view, pending, slow, error, errorKind, redeem, reset } =
    useCounterFicha(shopId);
  const clearSession = useAuthStore((s) => s.clearSession);
  const [code, setCode] = useState("");
  const [scanAvailable, setScanAvailable] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let cancelled = false;
    void canScanQr().then((ok) => {
      if (!cancelled) setScanAvailable(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!scanning || !videoRef.current) return;
    const stop = startQrScan(
      videoRef.current,
      (found) => {
        setScanning(false);
        setCode(formatFichaCode(found));
        void redeem(found);
      },
      (failure) => {
        setScanning(false);
        setScanError(scanErrorMessage(failure));
      },
    );
    return stop;
  }, [scanning, redeem]);

  function submit(event: FormEvent) {
    event.preventDefault();
    // Leitura digitada: desliga a câmera, que sairia da tela ainda ligada.
    setScanning(false);
    void redeem(code);
  }

  function next() {
    reset();
    setCode("");
    setScanError(null);
  }

  return (
    <div className="flex flex-col gap-4">
      {!view ? (
        <>
          {scanAvailable ? (
            <div className="flex flex-col gap-2">
              {scanning ? (
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="aspect-square w-full rounded bg-black object-cover"
                />
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setScanError(null);
                  setScanning((v) => !v);
                }}
                className="rounded bg-sky-700 py-3 font-semibold text-white"
              >
                {scanning ? "Parar câmera" : "Ler QR"}
              </button>
            </div>
          ) : null}
          {scanError ? <p className="text-sm text-red-700">{scanError}</p> : null}

          <form onSubmit={submit} className="flex flex-col gap-2">
            <label className="flex flex-col text-sm text-gray-700">
              Código da ficha
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoCapitalize="characters"
                autoComplete="off"
                placeholder="ABCD-2345"
                className="mt-1 rounded border border-gray-400 bg-white px-3 py-2 font-mono text-xl tracking-widest uppercase"
              />
            </label>
            <button
              type="submit"
              disabled={pending || code.trim() === ""}
              className="rounded bg-gray-900 py-3 font-semibold text-white disabled:opacity-40"
            >
              {pending ? "Lendo…" : "Ler ficha"}
            </button>
          </form>
        </>
      ) : null}

      {error ? (
        <div role="alert" className="rounded bg-red-100 p-3 text-red-800">
          <p className="!m-0">{error}</p>
          {errorKind === "UNAUTHENTICATED" ? (
            <button type="button" className="underline" onClick={clearSession}>
              Entrar de novo
            </button>
          ) : null}
        </div>
      ) : null}

      {view ? <Result view={view} slow={slow} onNext={next} /> : null}
    </div>
  );
}

function Result({
  view,
  slow,
  onNext,
}: {
  view: CounterFicha;
  slow: boolean;
  onNext: () => void;
}) {
  const done = view.orderStatus === "COMPLETED";
  const failed = view.orderStatus === "FAILED";
  const banner = done
    ? { text: "Entregar", tone: "bg-green-600 text-white" }
    : failed
      ? { text: "Não entregar", tone: "bg-red-600 text-white" }
      : slow
        ? {
            text: "Demorando: não entregue, chame o responsável",
            tone: "bg-amber-500 text-white",
          }
        : { text: "Aguarde: reservando e cobrando…", tone: "bg-amber-100 text-amber-900" };

  return (
    <div className="flex flex-col gap-3">
      {view.alreadyRedeemed ? (
        <p className="!m-0 text-sm text-gray-600">
          Ficha já lida antes: é o mesmo pedido.
        </p>
      ) : null}
      <div
        role="status"
        aria-live="polite"
        className={cn("rounded p-4 text-center text-xl font-bold", banner.tone)}
      >
        {banner.text}
        {failed && view.failureReason ? (
          <p className="!m-0 mt-1 text-sm font-normal">{view.failureReason}</p>
        ) : null}
      </div>
      <ul className="flex flex-col gap-1">
        {view.items.map((item) => (
          <li
            key={item.productId}
            className="flex justify-between gap-3 rounded bg-white px-3 py-2"
          >
            <span>
              <strong>{item.quantity}×</strong> {item.productName}
            </span>
            <span className="shrink-0 text-gray-600">
              {formatCents(item.unitPriceInCents * item.quantity)}
            </span>
          </li>
        ))}
      </ul>
      <p className="!m-0 text-right font-semibold">
        Total {formatCents(view.totalInCents)}
      </p>
      <button
        type="button"
        onClick={onNext}
        className="rounded bg-gray-900 py-3 font-semibold text-white"
      >
        Próxima ficha
      </button>
    </div>
  );
}
