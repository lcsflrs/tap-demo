import { useAuthStore } from "@/features/auth/model/auth.store";

/** Há sessão com token? Pedidos exigem (US-21): o gateway tira o dono dele. */
export function useSignedIn(): boolean {
  return useAuthStore((s) => Boolean(s.session?.token));
}
