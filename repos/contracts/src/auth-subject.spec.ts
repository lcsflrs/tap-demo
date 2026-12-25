import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { AuthServiceService } from "./auth/v1";
import { resolveAuthProtoPath } from "./proto-path";

describe("P-04 tap.auth.v1", () => {
  test("contrato limitado ao subject opaco e à confirmação explícita", () => {
    const proto = readFileSync(resolveAuthProtoPath(), "utf8").replace(
      /\/\/[^\n]*/g,
      "",
    );
    expect(proto).toMatch(
      /message AuthSubjectExistsRequest\s*{\s*string auth_subject_id = 1;\s*}/,
    );
    expect(proto).toMatch(
      /message AuthSubjectExistsResponse\s*{\s*optional bool exists = 1;\s*}/,
    );
    const rpc = AuthServiceService.authSubjectExists;
    expect(rpc.path).toBe("/tap.auth.v1.AuthService/AuthSubjectExists");
    const request = { authSubjectId: "42" };
    expect(rpc.requestDeserialize(rpc.requestSerialize(request))).toEqual(
      request,
    );
    for (const exists of [true, false, undefined]) {
      expect(
        rpc.responseDeserialize(rpc.responseSerialize({ exists })).exists,
      ).toBe(exists);
    }
  });
});
