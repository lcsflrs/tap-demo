import { describe, expect, it } from 'bun:test';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { InventoryAdminToken } from './inventory-admin-token';

const TOKEN = 'token-de-teste-com-32-caracteres';

describe('InventoryAdminToken', () => {
  it('sem a variável, a mutation fica desligada', () => {
    expect(() => new InventoryAdminToken('').assertAuthorized(TOKEN)).toThrow(
      ForbiddenException,
    );
  });

  it('aceita o token certo e recusa ausente, errado ou de outro tamanho', () => {
    const guard = new InventoryAdminToken(TOKEN);
    expect(() => guard.assertAuthorized(TOKEN)).not.toThrow();
    for (const bad of [undefined, '', 'x', `${TOKEN}x`, [TOKEN]]) {
      expect(() => guard.assertAuthorized(bad)).toThrow(UnauthorizedException);
    }
  });

  it('token curto demais impede a subida', () => {
    expect(() => new InventoryAdminToken('curto')).toThrow(/at least 16/);
  });
});
