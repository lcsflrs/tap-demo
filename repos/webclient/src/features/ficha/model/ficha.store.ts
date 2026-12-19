import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type StateStorage,
} from "zustand/middleware";
import { newAttemptKey } from "../lib/cart-signature";

/** Só o id e a tentativa; o resto vem de `ficha(id)` (dono no servidor). */
export const FICHA_STORAGE_KEY = "tap-ficha:v1";
/** Chave mais velha que a validade da ficha (24 h) não é reaproveitada. */
export const KEY_TTL_MS = 24 * 60 * 60 * 1000;

type Persisted = {
  fichaId: string | null;
  key: string | null;
  signature: string | null;
  keyCreatedAt: number | null;
};

export type FichaState = Persisted & {
  /** Mesma assinatura reaproveita a chave (retry, duplo clique). */
  keyFor: (signature: string, now: number) => string;
  setActiveFicha: (fichaId: string) => void;
  /** Ficha terminou ou expirou: a próxima compra gera ficha nova. */
  forgetKey: () => void;
  /** Cliente dispensou o resultado, ou a sessão mudou. */
  dismiss: () => void;
};

const EMPTY: Persisted = {
  fichaId: null,
  key: null,
  signature: null,
  keyCreatedAt: null,
};

export function memoryStorage(): StateStorage {
  const data = new Map<string, string>();
  return {
    getItem: (name) => data.get(name) ?? null,
    setItem: (name, value) => void data.set(name, value),
    removeItem: (name) => void data.delete(name),
  };
}

export function createFichaStore(storage: StateStorage) {
  return create<FichaState>()(
    persist(
      (set, get) => ({
        ...EMPTY,
        keyFor: (signature, now) => {
          const { key, signature: current, keyCreatedAt } = get();
          if (
            key &&
            current === signature &&
            keyCreatedAt != null &&
            now - keyCreatedAt < KEY_TTL_MS
          ) {
            return key;
          }
          const fresh = newAttemptKey();
          set({ key: fresh, signature, keyCreatedAt: now });
          return fresh;
        },
        setActiveFicha: (fichaId) => set({ fichaId }),
        forgetKey: () => set({ key: null, signature: null, keyCreatedAt: null }),
        dismiss: () => set({ ...EMPTY }),
      }),
      {
        name: FICHA_STORAGE_KEY,
        storage: createJSONStorage(() => storage),
        partialize: ({ fichaId, key, signature, keyCreatedAt }) => ({
          fichaId,
          key,
          signature,
          keyCreatedAt,
        }),
      },
    ),
  );
}

export type FichaStore = ReturnType<typeof createFichaStore>;

export const useFichaStore = createFichaStore(
  typeof window !== "undefined" && window.localStorage
    ? window.localStorage
    : memoryStorage(),
);
