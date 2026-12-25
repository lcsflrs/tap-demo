import { fichaErrorKind } from "@/features/ficha/lib/ficha-errors";

export type PendentDataError = {
  message: string;
  /** Campo do formulário que o erro aponta, quando há um. */
  field?: "document";
  /** A sessão salva não vale mais: descartar e pedir novo login. */
  resetSession?: boolean;
};

/** Códigos do gateway para o cadastro (ADR-018, decisão 7). */
export function pendentDataError(error: unknown): PendentDataError {
  const code = (
    error as { errors?: ReadonlyArray<{ extensions?: { code?: unknown } }> }
  )?.errors?.[0]?.extensions?.code;
  if (code === "DOCUMENT_TAKEN") {
    return {
      field: "document",
      message: "Este CPF já está cadastrado em outra conta.",
    };
  }
  if (code === "ALREADY_COMPLETED") {
    // Concluído em outro aparelho: o token salvo ainda diz PENDENT, e só um
    // login novo traz o READY.
    return {
      resetSession: true,
      message: "Seu cadastro já foi concluído. Entre de novo para continuar.",
    };
  }
  if (code === "INVALID_PENDENT_DATA") {
    return { message: "CPF ou telefone inválido." };
  }
  if (fichaErrorKind(error) === "UNAUTHENTICATED") {
    return {
      resetSession: true,
      message: "Sua sessão expirou. Entre de novo.",
    };
  }
  return { message: "Não foi possível concluir o cadastro." };
}
