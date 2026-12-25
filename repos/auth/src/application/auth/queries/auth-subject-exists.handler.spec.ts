import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { describe, expect, it, jest } from "bun:test";
import { UserRepository } from "src/domain/repositories/user.repository";
import {
  AuthSubjectExistsHandler,
  AuthSubjectExistsQuery,
} from "./auth-subject-exists.handler";

function fixture() {
  const existsById = jest.fn();
  const users: UserRepository = {
    existsById,
    findById: jest.fn(),
    completePendentData: jest.fn(),
    findByEmail: jest.fn(),
    upsertByEmail: jest.fn(),
  };
  const handler = new AuthSubjectExistsHandler(users);
  return {
    existsById,
    lookup: (id: string) => handler.execute(new AuthSubjectExistsQuery(id)),
  };
}

describe("AuthSubjectExists", () => {
  it.each([
    "",
    " ",
    "0",
    "-1",
    "42 ",
    "042",
    "4.2",
    "1e2",
    "2147483648",
    "google-sub",
  ])(
    "rejeita subject não canônico %s antes de consultar User",
    async (subject) => {
      const { existsById, lookup } = fixture();
      await expect(lookup(subject)).rejects.toBeInstanceOf(BadRequestException);
      expect(existsById).not.toHaveBeenCalled();
    },
  );

  it("consulta somente o id e preserva a indisponibilidade", async () => {
    const { existsById, lookup } = fixture();
    existsById.mockRejectedValue(new Error("connection lost"));
    await expect(lookup("42")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(existsById).toHaveBeenCalledWith(42);
  });
});
