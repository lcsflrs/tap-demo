import { describe, expect, it } from "bun:test";
import { formatCents, getMoneyFormatted } from "./format";

const plain = (text: string) => text.replace(/\s/g, " ");

describe("format (US-30a)", () => {
  it("getMoneyFormatted não sobe centavo por erro de ponto flutuante", () => {
    expect(plain(getMoneyFormatted(1.1))).toBe("R$ 1,10");
    expect(plain(getMoneyFormatted(0.07))).toBe("R$ 0,07");
    for (let cents = 0; cents <= 20000; cents += 1) {
      const text = getMoneyFormatted(cents / 100);
      if (text !== formatCents(cents)) {
        throw new Error(`${cents} centavos viraram ${text}`);
      }
    }
  });

  it("getMoneyFormatted ainda arredonda fração de centavo para cima (juros)", () => {
    expect(plain(getMoneyFormatted(1.101))).toBe("R$ 1,11");
    expect(plain(getMoneyFormatted(10 / 3))).toBe("R$ 3,34");
  });
});
