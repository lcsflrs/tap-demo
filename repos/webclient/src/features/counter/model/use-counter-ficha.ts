import { useCallback, useEffect, useRef, useState } from "react";
import { useApolloClient } from "@apollo/client/react";
import { COUNTER_FICHA, REDEEM_FICHA } from "@/features/ficha/api/ficha.graphql";
import { normalizeFichaCode } from "@/features/ficha/lib/ficha-code";
import {
  counterErrorMessage,
  fichaErrorKind,
  type FichaErrorKind,
} from "@/features/ficha/lib/ficha-errors";
import { nextPoll, type PollError } from "@/features/ficha/lib/next-poll";
import type { CounterFicha } from "@/features/ficha/model/types";
import { mergeCounterView } from "../lib/merge-counter-view";

type Tracking = { code: string; shopId: number; since: number };

/**
 * Leitura no balcão e acompanhamento até entregar ou não (ADR-016). A
 * consulta `counterFicha` é só leitura; a leitura repetida devolve o mesmo
 * pedido. A página é remontada quando a loja do balcão muda.
 */
export function useCounterFicha(shopId: number) {
  const client = useApolloClient();
  const [view, setView] = useState<CounterFicha | null>(null);
  const [errorKind, setErrorKind] = useState<FichaErrorKind | null>(null);
  const [pending, setPending] = useState(false);
  const [slow, setSlow] = useState(false);
  const [tracking, setTracking] = useState<Tracking | null>(null);
  // Enter e câmera ao mesmo tempo: a segunda leitura voltaria como "já lida".
  const redeemingRef = useRef(false);

  const redeem = useCallback(
    async (raw: string) => {
      if (redeemingRef.current) return;
      const code = normalizeFichaCode(raw);
      setErrorKind(null);
      setSlow(false);
      if (!code) {
        setErrorKind("BAD_REQUEST");
        return;
      }
      redeemingRef.current = true;
      setPending(true);
      try {
        const { data } = await client.mutate<{ redeemFicha: CounterFicha }>({
          mutation: REDEEM_FICHA,
          variables: { input: { code, shopId } },
        });
        if (!data) throw new Error("redeemFicha sem resposta");
        setView(data.redeemFicha);
        setTracking({ code, shopId, since: Date.now() });
      } catch (err) {
        setView(null);
        setTracking(null);
        setErrorKind(fichaErrorKind(err));
      } finally {
        redeemingRef.current = false;
        setPending(false);
      }
    },
    [client, shopId],
  );

  const reset = useCallback(() => {
    setView(null);
    setErrorKind(null);
    setSlow(false);
    setTracking(null);
  }, []);

  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let terminal = false;
    let inFlight = false;
    let done = false;

    const run = async () => {
      if (cancelled || terminal || done || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      let error: PollError = null;
      try {
        const { data } = await client.query<{ counterFicha: CounterFicha }>({
          query: COUNTER_FICHA,
          variables: { input: { code: tracking.code, shopId: tracking.shopId } },
        });
        if (cancelled) return;
        if (!data) throw new Error("counterFicha sem resposta");
        failures = 0;
        terminal = data.counterFicha.orderStatus !== "PROCESSING";
        const next = data.counterFicha;
        setView((prev) => mergeCounterView(prev, next));
      } catch (err) {
        if (cancelled) return;
        const kind = fichaErrorKind(err);
        if (kind === "UNAUTHENTICATED" || kind === "FORBIDDEN") {
          error = "auth";
          setErrorKind(kind);
        } else {
          error = "transient";
          failures += 1;
        }
      } finally {
        inFlight = false;
      }
      if (cancelled) return;
      const decision = nextPoll({
        stage: terminal ? "terminal" : "processing",
        role: "counter",
        now: Date.now(),
        expiresAt: null,
        processingSince: tracking.since,
        hidden: typeof document !== "undefined" && document.hidden,
        error,
        consecutiveFailures: failures,
      });
      if (decision.kind === "stop") {
        // Fim ou sessão inválida: a volta à aba não religa a consulta.
        done = true;
        return;
      }
      setSlow(decision.slow);
      timer = setTimeout(() => void run(), decision.ms);
    };

    // Aba de volta: o intervalo escondido é de 30 s; consulta já.
    const onVisible = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    timer = setTimeout(() => void run(), 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [client, tracking]);

  return {
    view,
    pending,
    slow,
    error: errorKind ? counterErrorMessage(errorKind) : null,
    errorKind,
    redeem,
    reset,
  };
}
