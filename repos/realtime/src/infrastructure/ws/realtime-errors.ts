import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';

/*
 * Por WebSocket o formatError do Apollo não roda: o código vai em
 * `extensions` da própria exceção, que o GraphQLError copia do
 * originalError, e o AllExceptionsFilter repassa HttpException (ADR-013).
 */

export class UnauthenticatedException extends UnauthorizedException {
  readonly extensions = { code: 'UNAUTHENTICATED' };
  constructor() {
    super('Authentication required');
  }
}

export class MonitorDisabledException extends ForbiddenException {
  readonly extensions = { code: 'MONITOR_DISABLED' };
  constructor() {
    super('Monitor mode is disabled (REALTIME_MONITOR_ENABLED)');
  }
}

export class TooManySubscriptionsException extends HttpException {
  readonly extensions = { code: 'TOO_MANY_SUBSCRIPTIONS' };
  constructor() {
    super('Too many subscriptions', HttpStatus.TOO_MANY_REQUESTS);
  }
}
