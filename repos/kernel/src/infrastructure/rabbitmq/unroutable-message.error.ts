/**
 * O broker devolveu a mensagem (`basic.return`): nenhuma fila está ligada à
 * routing key. Publicada com `mandatory`, a mensagem não foi entregue a
 * ninguém, então o outbox a trata como falha de publicação e tenta de novo.
 */
export class UnroutableMessageError extends Error {
  constructor(
    public readonly routingKey: string,
    public readonly replyText: string,
  ) {
    super(
      `No queue bound to routing key "${routingKey}" (broker returned ${replyText}); message not delivered`,
    );
    this.name = 'UnroutableMessageError';
  }
}
