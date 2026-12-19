import { useCallback, useEffect, useRef, useState } from "react";
import { useApolloClient, useSubscription } from "@apollo/client/react";
import { FICHA, MY_DOMAIN_EVENTS, ORDER_STATUS } from "../api/ficha.graphql";
import { fichaErrorKind } from "../lib/ficha-errors";
import { nextPoll, type PollError, type PollStage } from "../lib/next-poll";
import { purchaseStateOf, type PurchaseState } from "../lib/purchase-state";
import { useFichaStore } from "./ficha.store";
import type { Ficha, OrderState } from "./types";

export type TrackingStop = "auth" | "not-found" | null;

function stageOf(ficha: Ficha, order: OrderState | null): PollStage {
  if (ficha.status === "EXPIRED") return "terminal";
  if (order && order.status !== "PROCESSING") return "terminal";
  return ficha.status === "REDEEMED" ? "processing" : "awaiting";
}

/**
 * Acompanha a ficha do cliente até o fim (US-30b). A fonte de verdade é
 * `ficha(id)` e `orderById`; os eventos do próprio cliente (realtime, MINE)
 * só antecipam a próxima consulta. Uma consulta por vez; estado final para.
 */
export function useFichaTracking(fichaId: string) {
  const client = useApolloClient();
  const [ficha, setFicha] = useState<Ficha | null>(null);
  const [order, setOrder] = useState<OrderState | null>(null);
  const [slow, setSlow] = useState(false);
  const [stopped, setStopped] = useState<TrackingStop>(null);
  const [terminal, setTerminal] = useState(false);
  const pokeRef = useRef<() => void>(() => {});

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let again = false;
    let done = false;
    let failures = 0;
    let stage: PollStage = "awaiting";
    let expiresAt: number | null = null;
    let processingSince: number | null = null;

    const run = async () => {
      if (cancelled || done) return;
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      clearTimeout(timer);
      let error: PollError = null;
      try {
        const fichaResult = await client.query<{ ficha: Ficha }>({
          query: FICHA,
          variables: { id: fichaId },
        });
        const current = fichaResult.data?.ficha;
        if (!current) throw new Error("ficha sem resposta");
        // A ficha aparece mesmo se o pedido ainda não responder.
        if (!cancelled) setFicha(current);
        let currentOrder: OrderState | null = null;
        if (current.status === "REDEEMED" && current.orderId) {
          try {
            const orderResult = await client.query<{ orderById: OrderState }>({
              query: ORDER_STATUS,
              variables: { id: current.orderId },
            });
            currentOrder = orderResult.data?.orderById ?? null;
          } catch (err) {
            // Só o 404 da ficha descarta a ficha; o do pedido é transitório.
            if (fichaErrorKind(err) === "UNAUTHENTICATED") throw err;
            throw new Error("orderById indisponível");
          }
        }
        if (cancelled) return;
        expiresAt = Date.parse(current.expiresAt);
        stage = stageOf(current, currentOrder);
        if (stage === "processing" && processingSince == null) {
          processingSince = Date.now();
        }
        failures = 0;
        setFicha(current);
        setOrder(currentOrder);
      } catch (err) {
        if (cancelled) return;
        const kind = fichaErrorKind(err);
        error =
          kind === "UNAUTHENTICATED"
            ? "auth"
            : kind === "FICHA_NOT_FOUND"
              ? "not-found"
              : "transient";
        failures += 1;
      } finally {
        inFlight = false;
      }
      if (cancelled) return;

      const decision = nextPoll({
        stage,
        role: "customer",
        now: Date.now(),
        expiresAt,
        processingSince,
        hidden: typeof document !== "undefined" && document.hidden,
        error,
        consecutiveFailures: failures,
      });
      if (decision.kind === "stop") {
        done = true;
        if (decision.reason === "terminal") {
          // Próxima compra gera ficha nova; a ficha fica até o cliente sair.
          useFichaStore.getState().forgetKey();
          setTerminal(true);
        } else {
          setStopped(decision.reason);
        }
        return;
      }
      setSlow(decision.slow);
      if (again) {
        again = false;
        void run();
        return;
      }
      timer = setTimeout(() => void run(), decision.ms);
    };

    const onVisible = () => {
      if (!document.hidden) void run();
    };
    pokeRef.current = () => void run();
    document.addEventListener("visibilitychange", onVisible);
    void run();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [client, fichaId]);

  const onEvent = useCallback(() => pokeRef.current(), []);
  useSubscription(MY_DOMAIN_EVENTS, {
    variables: { correlationId: ficha?.correlationId ?? null },
    skip: terminal || stopped !== null,
    onData: onEvent,
  });

  const state: PurchaseState | null = ficha
    ? purchaseStateOf({ fichaStatus: ficha.status, order, slow })
    : null;

  return { ficha, order, state, stopped };
}
