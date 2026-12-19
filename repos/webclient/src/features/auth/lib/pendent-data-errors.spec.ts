import { describe, expect, it } from "bun:test";
import { pendentDataError } from "./pendent-data-errors";

const gql = (code: string) => ({ errors: [{ extensions: { code } }] });

describe("pendentDataError (US-33a, ADR-018)", () => {
  it("CPF de outra conta aponta o campo do CPF", () => {
    expect(pendentDataError(gql("DOCUMENT_TAKEN"))).toEqual({
      field: "document",
      message: "Este CPF já está cadastrado em outra conta.",
    });
  });

  it("cadastro já concluído e dado inválido têm mensagem própria", () => {
    expect(pendentDataError(gql("ALREADY_COMPLETED")).message).toContain(
      "já foi concluído",
    );
    expect(pendentDataError(gql("INVALID_PENDENT_DATA")).message).toContain(
      "inválido",
    );
  });

  it("sessão expirada pede para entrar de novo", () => {
    expect(pendentDataError(gql("UNAUTHENTICATED"))).toMatchObject({
      resetSession: true,
    });
  });

  it("cadastro concluído em outro aparelho descarta a sessão pendente", () => {
    // Sem isso a sessão salva segue pendent e o modal reabre a cada visita.
    expect(pendentDataError(gql("ALREADY_COMPLETED"))).toMatchObject({
      resetSession: true,
    });
  });

  it("qualquer outro erro cai na mensagem genérica", () => {
    expect(pendentDataError(new Error("rede")).message).toBe(
      "Não foi possível concluir o cadastro.",
    );
  });
});
