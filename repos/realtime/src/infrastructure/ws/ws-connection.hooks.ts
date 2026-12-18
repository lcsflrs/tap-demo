import { GraphQLError } from 'graphql';
import {
  extractBearer,
  RealtimeJwtVerifier,
  RealtimeUser,
} from '../auth/realtime-jwt.verifier';
import { SubscriptionLimiter } from './subscription-limiter';

/** Teto do setTimeout (2^31-1 ms); atraso maior dispara na hora. */
const MAX_TIMER_MS = 2_147_483_647;
export const CLOSE_FORBIDDEN = 4403;

type ClosableSocket = { close(code?: number, reason?: string): void };

/** Estado da conexão em `ctx.extra` (o cliente não escreve aqui). */
export type ConnectionState = {
  socket?: ClosableSocket;
  user?: RealtimeUser;
  subscriptionIds?: Set<string>;
  expiryTimer?: unknown;
};

export type WsContextLike = {
  connectionParams?: Readonly<Record<string, unknown>>;
  extra: ConnectionState;
};

export type RealtimeGqlContext = { user: RealtimeUser | null };

function tokenFrom(params: WsContextLike['connectionParams']): string | null {
  if (!params) return null;
  const fromHeader = extractBearer(params.authorization);
  if (fromHeader) return fromHeader;
  return typeof params.token === 'string' && params.token.trim()
    ? params.token.trim()
    : null;
}

/** Relógio e timer injetáveis (o bun:test não avança timers falsos). */
export type WsClock = {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
};

export const systemClock: WsClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function clearExpiry(state: ConnectionState, clock: WsClock): void {
  if (state.expiryTimer !== undefined) clock.clearTimer(state.expiryTimer);
  state.expiryTimer = undefined;
}

/** Fecha a conexão quando o token vence (agora > exp), rearmando acima do teto. */
function armExpiry(state: ConnectionState, expSeconds: number, clock: WsClock) {
  const deadline = (expSeconds + 1) * 1000;
  const arm = () => {
    const delay = Math.min(Math.max(deadline - clock.now(), 0), MAX_TIMER_MS);
    state.expiryTimer = clock.setTimer(() => {
      if (clock.now() >= deadline) {
        state.expiryTimer = undefined;
        state.socket?.close(CLOSE_FORBIDDEN, 'Token expired');
      } else {
        arm();
      }
    }, delay);
  };
  arm();
}

/**
 * Hooks do `graphql-ws` (ADR-013): JWT no handshake, limites de
 * subscriptions e contexto GraphQL com o usuário. Puros, sem Nest.
 */
export function createWsHooks(
  verifier: RealtimeJwtVerifier,
  limiter: SubscriptionLimiter,
  clock: WsClock = systemClock,
) {
  return {
    onConnect(ctx: WsContextLike): boolean {
      const token = tokenFrom(ctx.connectionParams);
      const user = token ? verifier.verify(token, clock.now()) : null;
      if (!user) return false;
      ctx.extra.user = user;
      ctx.extra.subscriptionIds = new Set();
      armExpiry(ctx.extra, user.exp, clock);
      // `true`, nunca o usuário: objeto devolvido vai no connection_ack.
      return true;
    },

    onSubscribe(
      ctx: WsContextLike,
      id: string,
    ): readonly GraphQLError[] | undefined {
      const { user, subscriptionIds } = ctx.extra;
      if (!user || !subscriptionIds) {
        return [
          new GraphQLError('Authentication required', {
            extensions: { code: 'UNAUTHENTICATED' },
          }),
        ];
      }
      if (!limiter.tryAcquire(user.customerId, subscriptionIds, id)) {
        return [
          new GraphQLError('Too many subscriptions', {
            extensions: { code: 'TOO_MANY_SUBSCRIPTIONS' },
          }),
        ];
      }
      return undefined;
    },

    onComplete(ctx: WsContextLike, id: string): void {
      const { user, subscriptionIds } = ctx.extra;
      if (user && subscriptionIds) {
        limiter.release(user.customerId, subscriptionIds, id);
      }
    },

    onClose(ctx: WsContextLike): void {
      clearExpiry(ctx.extra, clock);
      const { user, subscriptionIds } = ctx.extra;
      if (user && subscriptionIds) {
        limiter.releaseAll(user.customerId, subscriptionIds);
      }
    },

    context(ctx: WsContextLike): RealtimeGqlContext {
      return { user: ctx.extra.user ?? null };
    },
  };
}
