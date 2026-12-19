import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';

/**
 * Só operador do balcão (claim `operator` do JWT, ADR-016). Roda depois do
 * `GqlAuthGuard`, que valida o token e preenche `req.user`: em
 * `@UseGuards(GqlAuthGuard, OperatorGuard)` a ordem importa.
 */
@Injectable()
export class OperatorGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = GqlExecutionContext.create(context).getContext<{
      req?: { user?: { operator?: unknown } };
    }>().req;
    if (req?.user?.operator !== true) {
      throw new ForbiddenException('operator only');
    }
    return true;
  }
}
