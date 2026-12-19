import { describe, expect, it } from "bun:test";
import { mapGatewaySignIn } from "./map-gateway-sign-in";

const payload = {
  token: "t",
  status: "READY",
  hasCreditCard: false,
  user: { id: 7, name: "Ana", email: "ana@tap.dev" },
};

describe("mapGatewaySignIn (US-30b)", () => {
  it("leva o claim operator do login para a sessão", () => {
    const content = mapGatewaySignIn({
      ...payload,
      user: { ...payload.user, operator: true },
    });
    expect(content.user.operator).toBe(true);
  });

  it("sem o campo, ou com valor que não é true, não é operador", () => {
    expect(mapGatewaySignIn(payload).user.operator).toBe(false);
    expect(
      mapGatewaySignIn({
        ...payload,
        user: { ...payload.user, operator: "true" as never },
      }).user.operator,
    ).toBe(false);
  });
});
