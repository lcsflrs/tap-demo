import { useAuthStore } from "@/features/auth/model/auth.store";
import { useSignedIn } from "@/features/auth/model/use-signed-in";

/**
 * Pedidos exigem sessão (US-21): o gateway tira o dono do token. Sem sessão,
 * mostra o aviso com o botão que abre o login em vez de deixar a página falhar.
 */
export function SignInRequired({ className }: { className?: string }) {
  const signedIn = useSignedIn();
  const openSignIn = useAuthStore((s) => s.openSignIn);
  if (signedIn) return null;
  return (
    <p className={className} role="status">
      Entre na sua conta para cadastrar pedidos: o pedido fica no seu nome.{" "}
      <button type="button" onClick={openSignIn}>
        Entrar
      </button>
    </p>
  );
}
