import {
  createParamDecorator,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';

export type GatewayAuthUser = {
  customerId: number;
  email: string;
  name: string;
  operator: boolean;
};

export const CurrentAuthUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): GatewayAuthUser => {
    const gql = GqlExecutionContext.create(context);
    const req = gql.getContext<{
      req?: { user?: Partial<GatewayAuthUser> };
    }>().req;
    const customerId = req?.user?.customerId;
    if (typeof customerId !== 'number') {
      throw new UnauthorizedException('Missing bearer token');
    }
    return {
      customerId,
      email: req.user?.email ?? '',
      name: req.user?.name ?? '',
      operator: req.user?.operator === true,
    };
  },
);
