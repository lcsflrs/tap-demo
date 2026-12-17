/**
 * Sinaliza que o efeito externo de uma mensagem pode ter acontecido, mas a
 * resposta não chegou (ex.: timeout depois de enviar ao gateway de
 * pagamento). Re-tentar às cegas poderia repetir o efeito, então o
 * `RabbitmqService` manda a mensagem direto para a DLQ com
 * `x-tap-dlq-reason: indeterminate`, sem passar pela cadeia de retry. Um
 * operador confere o estado no sistema externo antes do replay.
 *
 * Diferente de `PoisonMessageError`: a mensagem é válida e o replay pode dar
 * certo depois da investigação.
 */
export class IndeterminateOutcomeError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'IndeterminateOutcomeError';
    if (cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: cause,
        enumerable: false,
      });
    }
  }
}
