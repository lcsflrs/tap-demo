import { describe, expect, it } from "bun:test";
import { normalizeClientIp } from "./client-ip";

describe("normalizeClientIp (ADR-012)", () => {
  it.each([
    ["203.0.113.9", "203.0.113.9"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["2001:db8:1:2::1", "2001:0db8:0001:0002::/64"],
    ["2001:DB8:1:2:abcd:ef01:2345:6789", "2001:0db8:0001:0002::/64"],
    ["::1", "0000:0000:0000:0000::/64"],
    ["fe80::1%eth0", "fe80:0000:0000:0000::/64"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizeClientIp(raw)).toBe(expected);
  });

  it.each(["", "  ", "not-an-ip", "999.1.1.1", undefined, null])(
    "valor inválido (%p) → null",
    (raw) => {
      expect(normalizeClientIp(raw)).toBeNull();
    },
  );
});
