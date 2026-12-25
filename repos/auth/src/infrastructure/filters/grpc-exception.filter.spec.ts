import { describe, expect, it } from "bun:test";
import { status } from "@grpc/grpc-js";
import {
  ArgumentsHost,
  ConflictException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { firstValueFrom } from "rxjs";
import { GrpcExceptionFilter } from "./grpc-exception.filter";

describe("GrpcExceptionFilter do auth — 503 (US-23)", () => {
  it("ServiceUnavailableException vira UNAVAILABLE", async () => {
    const err = await firstValueFrom(
      new GrpcExceptionFilter().catch(
        new ServiceUnavailableException("Could not send the code"),
        {} as ArgumentsHost,
      ),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toEqual({
      code: status.UNAVAILABLE,
      message: "Could not send the code",
    });
  });
});

describe("GrpcExceptionFilter do auth — dados pendentes (US-33a)", () => {
  async function codeOf(exception: unknown) {
    return firstValueFrom(
      new GrpcExceptionFilter().catch(exception, {} as ArgumentsHost),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
  }

  it("Conflict vira ALREADY_EXISTS", async () => {
    expect(
      await codeOf(new ConflictException("Document already in use")),
    ).toEqual({
      code: status.ALREADY_EXISTS,
      message: "Document already in use",
    });
  });

  it("PreconditionFailed vira FAILED_PRECONDITION", async () => {
    expect(
      await codeOf(
        new PreconditionFailedException("Pendent data already completed"),
      ),
    ).toEqual({
      code: status.FAILED_PRECONDITION,
      message: "Pendent data already completed",
    });
  });
});
