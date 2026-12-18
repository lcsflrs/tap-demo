import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';

export const ADMIN_TOKEN_HEADER = 'x-inventory-admin-token';
const MIN_TOKEN_LENGTH = 16;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Token da mutation `adjustStock` (ADR-014). Sem `INVENTORY_ADMIN_TOKEN`, a
 * mutation fica desligada. A comparação é por hash, em tempo constante.
 */
@Injectable()
export class InventoryAdminToken {
  private readonly expected: Buffer | null;

  constructor(token: string | undefined = process.env.INVENTORY_ADMIN_TOKEN) {
    const value = token?.trim() ?? '';
    if (value.length > 0 && value.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `INVENTORY_ADMIN_TOKEN must have at least ${MIN_TOKEN_LENGTH} characters`,
      );
    }
    this.expected = value.length > 0 ? digest(value) : null;
  }

  assertAuthorized(header: string | string[] | undefined): void {
    if (!this.expected) {
      throw new ForbiddenException(
        'adjustStock is disabled (INVENTORY_ADMIN_TOKEN)',
      );
    }
    const provided = typeof header === 'string' ? header : '';
    if (!provided || !timingSafeEqual(digest(provided), this.expected)) {
      throw new UnauthorizedException('Invalid inventory admin token');
    }
  }
}
