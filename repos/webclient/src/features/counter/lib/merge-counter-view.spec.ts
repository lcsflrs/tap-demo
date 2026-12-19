import { describe, expect, it } from "bun:test";
import type { CounterFicha } from "@/features/ficha/model/types";
import { mergeCounterView } from "./merge-counter-view";

const view = (over: Partial<CounterFicha>): CounterFicha =>
  ({ alreadyRedeemed: false, orderStatus: "PROCESSING", ...over }) as CounterFicha;

describe("mesclagem da consulta do balcão (U30b-16)", () => {
  it("alreadyRedeemed vem da leitura, não da consulta", () => {
    const merged = mergeCounterView(
      view({ alreadyRedeemed: false }),
      view({ alreadyRedeemed: true, orderStatus: "COMPLETED" }),
    );
    expect(merged.alreadyRedeemed).toBe(false);
    expect(merged.orderStatus).toBe("COMPLETED");
  });

  it("sem leitura anterior, usa a consulta", () => {
    expect(mergeCounterView(null, view({ alreadyRedeemed: true })).alreadyRedeemed).toBe(true);
  });
});
