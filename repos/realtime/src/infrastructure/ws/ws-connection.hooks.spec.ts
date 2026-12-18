import { describe, expect, it, jest } from 'bun:test';
import { TEST_SECRET, tokenFor } from '../../test-support/jwt';
import { RealtimeJwtVerifier } from '../auth/realtime-jwt.verifier';
import { isMonitorEnabled } from './monitor-config';
import { SubscriptionLimiter } from './subscription-limiter';
import {
  CLOSE_FORBIDDEN,
  ConnectionState,
  createWsHooks,
} from './ws-connection.hooks';

const verifier = new RealtimeJwtVerifier(TEST_SECRET);

function conn(params?: Record<string, unknown>) {
  const socket = { close: jest.fn() };
  const extra: ConnectionState = { socket };
  return { ctx: { connectionParams: params, extra }, socket };
}

describe('onConnect (AC1)', () => {
  const hooks = createWsHooks(verifier, new SubscriptionLimiter(10, 30));

  it.each([
    ['sem params', undefined],
    ['sem token', {}],
    ['token inválido', { authorization: 'Bearer abc.def.ghi' }],
    ['authorization não string', { authorization: ['Bearer x'] }],
    ['token não string', { token: 42 }],
  ])('%s → false (fecha 4403)', (_l, params) => {
    const { ctx } = conn(params as never);
    expect(hooks.onConnect(ctx)).toBe(false);
    expect(ctx.extra.user).toBeUndefined();
  });

  it('Bearer válido → true (nunca devolve o usuário) e contexto com ele', () => {
    const { ctx } = conn({ authorization: `bearer ${tokenFor(7)}` });
    expect(hooks.onConnect(ctx)).toBe(true);
    expect(hooks.context(ctx).user?.customerId).toBe(7);
    hooks.onClose(ctx);
  });

  it('authorization tem precedência sobre token', () => {
    const { ctx } = conn({
      authorization: `Bearer ${tokenFor(7)}`,
      token: tokenFor(8),
    });
    hooks.onConnect(ctx);
    expect(ctx.extra.user?.customerId).toBe(7);
    hooks.onClose(ctx);
  });

  it('token simples em `token` é aceito', () => {
    const { ctx } = conn({ token: tokenFor(9) });
    expect(hooks.onConnect(ctx)).toBe(true);
    hooks.onClose(ctx);
  });
});

/** Relógio manual: guarda o timer pendente e o dispara sob demanda. */
function manualClock(start: number) {
  const state = {
    now: start,
    pending: null as null | { fn: () => void; ms: number },
    cleared: 0,
  };
  const clock = {
    now: () => state.now,
    setTimer: (fn: () => void, ms: number) => {
      state.pending = { fn, ms };
      return state.pending;
    },
    clearTimer: () => {
      state.cleared += 1;
      state.pending = null;
    },
  };
  const fire = () => {
    const p = state.pending;
    if (!p) throw new Error('sem timer pendente');
    state.pending = null;
    state.now += p.ms;
    p.fn();
  };
  return { state, clock, fire };
}

describe('expiração do token com a conexão aberta', () => {
  it('fecha 4403 quando agora passa do exp (exp == agora ainda vale)', () => {
    const start = Date.UTC(2026, 11, 18);
    const { state, clock, fire } = manualClock(start);
    const hooks = createWsHooks(verifier, new SubscriptionLimiter(), clock);
    const exp = Math.floor(start / 1000) + 5;
    const { ctx, socket } = conn({
      authorization: `Bearer ${tokenFor(7, exp)}`,
    });
    expect(hooks.onConnect(ctx)).toBe(true);
    expect(state.pending?.ms).toBe(6_000);
    fire();
    expect(socket.close).toHaveBeenCalledWith(CLOSE_FORBIDDEN, 'Token expired');
  });

  it('exp além de 24,8 dias: timer no teto, rearma e não fecha cedo', () => {
    const start = Date.UTC(2026, 11, 18);
    const { state, clock, fire } = manualClock(start);
    const hooks = createWsHooks(verifier, new SubscriptionLimiter(), clock);
    const exp = Math.floor(start / 1000) + 30 * 24 * 3600;
    const { ctx, socket } = conn({
      authorization: `Bearer ${tokenFor(7, exp)}`,
    });
    hooks.onConnect(ctx);
    expect(state.pending?.ms).toBe(2_147_483_647);
    fire();
    expect(socket.close).not.toHaveBeenCalled();
    expect(state.pending).not.toBeNull();
    hooks.onClose(ctx);
    expect(state.cleared).toBe(1);
    expect(ctx.extra.expiryTimer).toBeUndefined();
  });
});

describe('limites de subscriptions (D6)', () => {
  it('por conexão; libera no complete e no close sem decremento duplo', () => {
    const limiter = new SubscriptionLimiter(2, 30);
    const hooks = createWsHooks(verifier, limiter);
    const { ctx } = conn({ authorization: `Bearer ${tokenFor(7)}` });
    hooks.onConnect(ctx);
    expect(hooks.onSubscribe(ctx, 'a')).toBeUndefined();
    expect(hooks.onSubscribe(ctx, 'b')).toBeUndefined();
    const over = hooks.onSubscribe(ctx, 'c');
    expect(over?.[0].extensions.code).toBe('TOO_MANY_SUBSCRIPTIONS');
    hooks.onComplete(ctx, 'a');
    expect(hooks.onSubscribe(ctx, 'c')).toBeUndefined();
    hooks.onComplete(ctx, 'b');
    hooks.onClose(ctx);
    hooks.onComplete(ctx, 'c');
    expect(limiter.activeFor(7)).toBe(0);
  });

  it('reuso de id antes do onComplete da anterior não abre vaga extra', () => {
    // graphql-ws apaga o id no `complete` e só chama onComplete depois do
    // return() do iterador: um `subscribe` com o mesmo id cabe nessa janela.
    const limiter = new SubscriptionLimiter(2, 30);
    const hooks = createWsHooks(verifier, limiter);
    const { ctx } = conn({ authorization: `Bearer ${tokenFor(7)}` });
    hooks.onConnect(ctx);
    expect(hooks.onSubscribe(ctx, 'a')).toBeUndefined();
    expect(hooks.onSubscribe(ctx, 'b')).toBeUndefined();
    const reused = hooks.onSubscribe(ctx, 'a');
    expect(reused?.[0].extensions.code).toBe('TOO_MANY_SUBSCRIPTIONS');
    hooks.onComplete(ctx, 'a');
    expect(limiter.activeFor(7)).toBe(1);
    hooks.onClose(ctx);
  });

  it('por usuário somando conexões', () => {
    const limiter = new SubscriptionLimiter(10, 2);
    const hooks = createWsHooks(verifier, limiter);
    const one = conn({ authorization: `Bearer ${tokenFor(7)}` }).ctx;
    const two = conn({ authorization: `Bearer ${tokenFor(7)}` }).ctx;
    hooks.onConnect(one);
    hooks.onConnect(two);
    expect(hooks.onSubscribe(one, 'a')).toBeUndefined();
    expect(hooks.onSubscribe(two, 'a')).toBeUndefined();
    expect(hooks.onSubscribe(two, 'b')?.[0].extensions.code).toBe(
      'TOO_MANY_SUBSCRIPTIONS',
    );
    hooks.onClose(one);
    hooks.onClose(two);
  });

  it('subscribe sem usuário (não deveria acontecer) → UNAUTHENTICATED', () => {
    const hooks = createWsHooks(verifier, new SubscriptionLimiter());
    expect(hooks.onSubscribe(conn().ctx, 'a')?.[0].extensions.code).toBe(
      'UNAUTHENTICATED',
    );
  });
});

describe('isMonitorEnabled (AC3)', () => {
  it.each([
    [{ NODE_ENV: 'development' }, true],
    [{ NODE_ENV: 'test' }, true],
    [{ NODE_ENV: 'production' }, false],
    [{}, false],
    [{ NODE_ENV: 'production', REALTIME_MONITOR_ENABLED: 'true' }, true],
    [{ NODE_ENV: 'development', REALTIME_MONITOR_ENABLED: 'FALSE' }, false],
  ])('%p → %p', (env, expected) => {
    expect(isMonitorEnabled(env as NodeJS.ProcessEnv)).toBe(expected);
  });
});
