import { describe, expect, it } from "bun:test";
import { formatFichaCode, normalizeFichaCode } from "./ficha-code";

describe("normalizeFichaCode (US-30b)", () => {
  it("aceita minúsculas, espaços e hífen, e troca O/I/L", () => {
    expect(normalizeFichaCode(" abcd-2345 ")).toBe("ABCD2345");
    expect(normalizeFichaCode("oiL0 2345")).toBe("0110" + "2345");
  });

  it("recusa tamanho errado e letras fora do alfabeto (U)", () => {
    expect(normalizeFichaCode("ABCD234")).toBeNull();
    expect(normalizeFichaCode("ABCD23456")).toBeNull();
    expect(normalizeFichaCode("ABCU2345")).toBeNull();
    expect(normalizeFichaCode("https://x")).toBeNull();
  });

  it("formata em dois blocos", () => {
    expect(formatFichaCode("ABCD2345")).toBe("ABCD-2345");
  });
});
