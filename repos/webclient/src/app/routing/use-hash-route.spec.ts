import { describe, expect, it } from "bun:test";
import { isStaffRoute, routeOf } from "./use-hash-route";

describe("rotas por hash", () => {
  it("reconhece o balcão com e sem query", () => {
    expect(routeOf("#/balcao").id).toBe("balcao");
    expect(routeOf("#/balcao?x=1").id).toBe("balcao");
    expect(routeOf("#/balcaox").id).toBe("cadastrar");
  });

  it("login no balcão ou monitor não desvia para o catálogo", () => {
    expect(isStaffRoute("#/balcao")).toBe(true);
    expect(isStaffRoute("#/monitor")).toBe(true);
    expect(isStaffRoute("#/catalog/1")).toBe(false);
    expect(isStaffRoute("#/store/checkout")).toBe(false);
    expect(isStaffRoute("")).toBe(false);
  });
});
