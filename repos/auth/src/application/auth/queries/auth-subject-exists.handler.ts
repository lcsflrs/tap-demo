import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { IQueryHandler, Query, QueryHandler } from "@nestjs/cqrs";
import { UserRepository } from "src/domain/repositories/user.repository";

export class AuthSubjectExistsQuery extends Query<boolean> {
  constructor(public readonly authSubjectId: string) {
    super();
  }
}

@QueryHandler(AuthSubjectExistsQuery)
export class AuthSubjectExistsHandler implements IQueryHandler<AuthSubjectExistsQuery> {
  constructor(private readonly users: UserRepository) {}

  async execute({ authSubjectId }: AuthSubjectExistsQuery): Promise<boolean> {
    // O sub emitido por AuthJwtService é String(User.id), um SERIAL do PostgreSQL.
    const id = Number(authSubjectId);
    if (
      !Number.isInteger(id) ||
      id < 1 ||
      id > 2_147_483_647 ||
      String(id) !== authSubjectId
    ) {
      throw new BadRequestException("Invalid authSubjectId");
    }

    try {
      return await this.users.existsById(id);
    } catch (cause) {
      throw new ServiceUnavailableException("Identity lookup unavailable", {
        cause,
      });
    }
  }
}
