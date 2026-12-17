import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import {
  AmqpConnectionManager,
  ChannelWrapper,
  connect,
} from 'amqp-connection-manager';
import type { ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import { randomUUID } from 'node:crypto';
import { IndeterminateOutcomeError } from './indeterminate-outcome.error';
import { PoisonMessageError } from './poison-message.error';
import { UnroutableMessageError } from './unroutable-message.error';
import {
  DLQ_NAME,
  DLX_NAME,
  HEADER_ATTEMPT,
  HEADER_CORRELATION_ID,
  HEADER_DLQ_REASON,
  HEADER_ERROR,
  HEADER_EVENT_ID,
  HEADER_EVENT_TYPE,
  HEADER_ORIGIN_QUEUE,
  HEADER_ORIGINAL_ROUTING_KEY,
  resolveRetryPolicy,
  retryExchangeName,
  retryQueueName,
  RetryPolicy,
  RetryPolicyName,
} from './retry-topology';

export const EXCHANGE_NAME = 'tap-eda.events';

export type SubscribeOptions = {
  exclusive?: boolean;
  autoDelete?: boolean;
  durable?: boolean;
  /**
   * Política de retry aplicada quando o handler lança erro transitório.
   * Omitido = `'default'`. `false` desliga retry/DLQ por completo para
   * esta fila (uso: filas efêmeras de fan-out, onde re-tentar não tem
   * valor) — erro vira `ack` + log, como no comportamento legado.
   */
  retryPolicy?: RetryPolicyName | false;
};

const MAX_ERROR_HEADER_LENGTH = 500;
const DEFAULT_CONSUMER_PREFETCH = 10;
const RETRY_PUBLISH_FAILURE_BACKOFF_MS = 1000;
/** Correlaciona um `basic.return` com o `publish` que o originou. */
const HEADER_PUBLISH_ID = 'x-tap-publish-id';

export type PublishOptions = {
  /**
   * Falha (`UnroutableMessageError`) se nenhuma fila estiver ligada à routing
   * key. Default `false`.
   */
  mandatory?: boolean;
};

@Injectable()
export class RabbitmqService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RabbitmqService.name);
  private connection!: AmqpConnectionManager;
  private channel!: ChannelWrapper;
  private opsChannel?: ChannelWrapper;
  private readonly subscriptions: Subscription[] = [];
  /** Falso a partir do shutdown: deliveries novos não chegam ao handler. */
  private consuming = true;
  private closed = false;
  /** Handlers em execução, para o shutdown esperar o ack/nack deles. */
  private readonly inFlight = new Set<Promise<void>>();
  private connected = false;
  /**
   * Devoluções (`basic.return`) por `x-tap-publish-id`. O broker manda o
   * return antes do ack da mesma mensagem, então quando o confirm resolve a
   * entrada já está aqui.
   */
  private readonly returned = new Map<string, string>();

  async onModuleInit() {
    const url = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';

    this.connection = connect([url]);
    this.connection.on('connect', () => {
      this.connected = true;
      this.logger.log('Connected to RabbitMQ');
    });
    this.connection.on('disconnect', (err) => {
      this.connected = false;
      this.logger.warn('Disconnected from RabbitMQ', err?.err?.message);
    });

    this.channel = this.connection.createChannel({
      setup: async (ch: ConfirmChannel) => {
        // Canal novo: devoluções do canal anterior não valem mais (o wrapper
        // republica o que ficou pendente com o mesmo publish-id).
        this.returned.clear();
        ch.on('return', (msg: ConsumeMessage) => this.onReturned(msg));
        await ch.assertExchange(EXCHANGE_NAME, 'topic', { durable: true });
        await ch.assertExchange(DLX_NAME, 'fanout', { durable: true });
        await ch.assertQueue(DLQ_NAME, { durable: true });
        await ch.bindQueue(DLQ_NAME, DLX_NAME, '');
      },
    });

    await this.channel.waitForConnect();
    this.logger.log(
      `Exchange "${EXCHANGE_NAME}" ready (DLX "${DLX_NAME}" / DLQ "${DLQ_NAME}")`,
    );
  }

  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Publica persistente no exchange principal. Com `mandatory`, uma mensagem
   * sem fila ligada lança `UnroutableMessageError` em vez de sumir.
   */
  async publish(
    routingKey: string,
    message: Record<string, unknown>,
    publishOptions: PublishOptions = {},
  ): Promise<void> {
    const publishId = randomUUID();
    const options: Options.Publish = {
      contentType: 'application/json',
      persistent: true,
      mandatory: publishOptions.mandatory ?? false,
      messageId:
        typeof message.eventId === 'string' ? message.eventId : undefined,
      // AMQP: segundos POSIX.
      timestamp: Math.floor(Date.now() / 1000),
      headers: { ...eventIdentityHeaders(message), [HEADER_PUBLISH_ID]: publishId },
    };
    try {
      await this.channel.publish(
        EXCHANGE_NAME,
        routingKey,
        Buffer.from(JSON.stringify(message)),
        options,
      );
      const replyText = this.returned.get(publishId);
      if (replyText !== undefined) {
        this.logger.debug(
          `Message returned by broker [${routingKey}] eventId=${String(message.eventId)}: ${replyText}`,
        );
        throw new UnroutableMessageError(routingKey, replyText);
      }
    } finally {
      this.returned.delete(publishId);
    }
    this.logger.debug(`Published [${routingKey}]`);
  }

  private onReturned(msg: ConsumeMessage): void {
    const publishId = msg?.properties?.headers?.[HEADER_PUBLISH_ID];
    if (typeof publishId !== 'string') return;
    const fields = msg.fields as unknown as {
      replyCode?: number;
      replyText?: string;
    };
    this.returned.set(
      publishId,
      `${fields.replyCode ?? '?'} ${fields.replyText ?? 'returned'}`,
    );
  }

  /**
   * Profundidade atual da DLQ terminal, para expor no health check sem
   * precisar abrir o management do RabbitMQ. `null` quando não foi possível
   * consultar (ex.: broker indisponível) — o chamador deve tratar como
   * "desconhecido", nunca como zero.
   */
  async dlqDepth(): Promise<number | null> {
    if (this.closed) return null;
    try {
      const ch = await this.getOpsChannel();
      const reply = await ch.checkQueue(DLQ_NAME);
      return reply.messageCount;
    } catch (err) {
      this.logger.warn(`Failed to check DLQ depth: ${(err as Error).message}`);
      return null;
    }
  }

  private async getOpsChannel(): Promise<ChannelWrapper> {
    if (!this.opsChannel) {
      this.opsChannel = this.connection.createChannel({
        setup: async (ch: ConfirmChannel) => {
          await ch.assertExchange(DLX_NAME, 'fanout', { durable: true });
          await ch.assertQueue(DLQ_NAME, { durable: true });
        },
      });
    }
    await this.opsChannel.waitForConnect();
    return this.opsChannel;
  }

  async subscribe(
    queue: string,
    routingKeys: string[],
    handler: (
      msg: Record<string, unknown>,
      routingKey: string,
    ) => Promise<void>,
    options?: SubscribeOptions,
  ): Promise<void> {
    const policy: RetryPolicy | null =
      options?.retryPolicy === false
        ? null
        : resolveRetryPolicy(options?.retryPolicy ?? 'default');

    const subscription: Subscription = { queue };
    const ch = this.connection.createChannel({
      setup: async (channel: ConfirmChannel) => {
        if (policy) {
          // Garante a DLX cedo — independe da ordem de bootstrap dos
          // módulos, já que a fila referencia o nome por argumento abaixo.
          await channel.assertExchange(DLX_NAME, 'fanout', { durable: true });
        }
        try {
          await channel.assertQueue(queue, {
            durable: options?.durable ?? true,
            exclusive: options?.exclusive ?? false,
            autoDelete: options?.autoDelete ?? false,
            deadLetterExchange: policy ? DLX_NAME : undefined,
          });
        } catch (err) {
          this.logQueuePreconditionFailure(queue, err);
          throw err;
        }
        for (const key of routingKeys) {
          await channel.bindQueue(queue, EXCHANGE_NAME, key);
        }
        if (policy) {
          await this.ensureRetryLevels(channel, policy.delaysMs);
        }
        // Limita mensagens sem ack por canal: sem isso o broker entrega a
        // fila inteira de uma vez e o handler roda tudo em paralelo.
        await channel.prefetch(consumerPrefetch());
        if (!this.consuming) return;
        const acks = tolerantAcks(channel, this.logger);
        const { consumerTag } = await channel.consume(queue, (msg) => {
          if (!msg) return;
          // Em shutdown: sem handler e sem ack; o broker devolve a mensagem
          // à fila quando o canal fechar.
          if (!this.consuming) return;
          this.track(this.handleDelivery(acks, queue, msg, policy, handler));
        });
        subscription.channel = channel;
        subscription.consumerTag = consumerTag;
        // O shutdown pode ter começado enquanto o consume era registrado.
        if (!this.consuming) await this.cancelSubscription(subscription);
      },
    });
    subscription.wrapper = ch;
    this.subscriptions.push(subscription);
    await ch.waitForConnect();
    this.logger.log(
      `Subscribed to [${routingKeys.join(', ')}] on queue "${queue}" ` +
        (policy
          ? `(retry="${policy.name}", delays=[${policy.delaysMs.join(',')}]ms)`
          : '(retry disabled)'),
    );
  }

  private async ensureRetryLevels(
    channel: ConfirmChannel,
    delaysMs: number[],
  ): Promise<void> {
    for (const delayMs of delaysMs) {
      const exchange = retryExchangeName(delayMs);
      const retryQueue = retryQueueName(delayMs);
      await channel.assertExchange(exchange, 'fanout', { durable: true });
      await channel.assertQueue(retryQueue, {
        durable: true,
        messageTtl: delayMs,
        // Fila expira -> default exchange -> entrega direto na fila cujo
        // nome é usado como routing key na publicação (ver publishToRetry).
        deadLetterExchange: '',
      });
      await channel.bindQueue(retryQueue, exchange, '');
    }
  }

  /**
   * Primeira fase do shutdown: cancela os consumers (o broker para de
   * entregar) e espera os handlers em voo darem ack/nack até `deadline`.
   */
  async stopConsuming(deadline: number): Promise<void> {
    this.consuming = false;
    await Promise.all(
      this.subscriptions.map((subscription) =>
        this.cancelSubscription(subscription),
      ),
    );
    if (this.inFlight.size === 0) return;
    this.logger.log(`Waiting for ${this.inFlight.size} in-flight handler(s)`);
    const finished = await settleBefore(
      Promise.allSettled([...this.inFlight]),
      deadline - Date.now(),
    );
    if (!finished) {
      this.logger.warn(
        `Shutdown deadline reached with ${this.inFlight.size} handler(s) in flight; ` +
          'their messages return to the broker when the channel closes',
      );
    }
  }

  private async cancelSubscription(subscription: Subscription): Promise<void> {
    const { channel, consumerTag } = subscription;
    if (!channel || !consumerTag) return;
    subscription.consumerTag = undefined;
    try {
      await channel.cancel(consumerTag);
    } catch (err) {
      this.logger.debug(
        `Cancel of consumer on "${subscription.queue}" failed: ${(err as Error).message}`,
      );
    }
  }

  private track(handling: Promise<void>): void {
    const tracked = handling
      .catch((err: unknown) => {
        this.logger.error(
          'Unhandled error while handling a delivery',
          err instanceof Error ? err.stack : String(err),
        );
      })
      .finally(() => this.inFlight.delete(tracked));
    this.inFlight.add(tracked);
  }

  private async handleDelivery(
    channel: AckChannel,
    queue: string,
    msg: ConsumeMessage,
    policy: RetryPolicy | null,
    handler: (
      msg: Record<string, unknown>,
      routingKey: string,
    ) => Promise<void>,
  ): Promise<void> {
    if (!policy) {
      // Sem retry/DLQ para esta fila (ex.: fan-out efêmero do realtime): a
      // fila nunca recebeu x-dead-letter-exchange, então nack(false,false)
      // seria descarte silencioso sem destino — mantemos ack + log, explícito.
      try {
        const content = JSON.parse(msg.content.toString());
        await handler(content, msg.fields.routingKey);
      } catch (err) {
        this.logger.error(
          `Error processing message from "${queue}" (retry disabled for this queue); dropping`,
          err instanceof Error ? err.stack : String(err),
        );
      } finally {
        channel.ack(msg);
      }
      return;
    }

    const headers = (msg.properties.headers ?? {}) as Record<string, unknown>;
    const originalRoutingKey =
      (headers[HEADER_ORIGINAL_ROUTING_KEY] as string | undefined) ??
      msg.fields.routingKey;

    let content: Record<string, unknown>;
    try {
      content = JSON.parse(msg.content.toString());
    } catch (err) {
      this.logger.error(
        `Poison message (invalid JSON) on queue "${queue}"; sending to DLQ`,
        err instanceof Error ? err.message : String(err),
      );
      channel.nack(msg, false, false);
      return;
    }

    try {
      await handler(content, originalRoutingKey);
      channel.ack(msg);
    } catch (err) {
      if (err instanceof PoisonMessageError) {
        this.logger.error(
          `Poison message on queue "${queue}" eventId=${eventIdOf(content)} ` +
            `eventType=${eventTypeOf(content)}: ${err.message}; sending to DLQ`,
        );
        channel.nack(msg, false, false);
        return;
      }
      if (err instanceof IndeterminateOutcomeError) {
        await this.sendIndeterminateToDlq(
          channel,
          queue,
          msg,
          headers,
          originalRoutingKey,
          err,
          content,
        );
        return;
      }
      await this.handleTransientFailure(
        channel,
        queue,
        msg,
        headers,
        originalRoutingKey,
        policy,
        err,
        content,
      );
    }
  }

  /** Resultado incerto: sem retry; DLQ com motivo, para investigação. */
  private async sendIndeterminateToDlq(
    channel: AckChannel,
    queue: string,
    msg: ConsumeMessage,
    headers: Record<string, unknown>,
    originalRoutingKey: string,
    err: IndeterminateOutcomeError,
    content: Record<string, unknown>,
  ): Promise<void> {
    this.logger.error(
      `Indeterminate outcome on queue "${queue}" eventId=${eventIdOf(content)} ` +
        `eventType=${eventTypeOf(content)} correlationId=${correlationIdOf(content)}: ` +
        `${err.message}; sending to DLQ for investigation (no blind retry)`,
    );
    try {
      await this.publishToDlq(
        queue,
        msg,
        headers,
        originalRoutingKey,
        attemptOf(headers),
        err.message,
        content,
        'indeterminate',
      );
    } catch (publishErr) {
      this.logger.error(
        `Failed to publish indeterminate message to DLQ from queue "${queue}"; ` +
          `nacking without requeue as last resort`,
        publishErr instanceof Error ? publishErr.stack : String(publishErr),
      );
      channel.nack(msg, false, false);
      return;
    }
    channel.ack(msg);
  }

  private async handleTransientFailure(
    channel: AckChannel,
    queue: string,
    msg: ConsumeMessage,
    headers: Record<string, unknown>,
    originalRoutingKey: string,
    policy: RetryPolicy,
    err: unknown,
    content: Record<string, unknown>,
  ): Promise<void> {
    const attempt = attemptOf(headers) + 1;
    const errorMessage = err instanceof Error ? err.message : String(err);

    if (attempt > policy.delaysMs.length) {
      this.logger.error(
        `Retries exhausted (${attempt - 1}/${policy.delaysMs.length}) on queue "${queue}" ` +
          `eventId=${eventIdOf(content)} eventType=${eventTypeOf(content)} ` +
          `correlationId=${correlationIdOf(content)}: ${errorMessage}; sending to DLQ`,
      );
      try {
        await this.publishToDlq(
          queue,
          msg,
          headers,
          originalRoutingKey,
          attempt - 1,
          errorMessage,
          content,
        );
      } catch (publishErr) {
        this.logger.error(
          `Failed to publish exhausted message to DLQ from queue "${queue}"; ` +
            `nacking without requeue as last resort`,
          publishErr instanceof Error ? publishErr.stack : String(publishErr),
        );
        channel.nack(msg, false, false);
        return;
      }
      channel.ack(msg);
      return;
    }

    const delayMs = policy.delaysMs[attempt - 1];
    this.logger.warn(
      `Retrying message from queue "${queue}" in ${delayMs}ms ` +
        `(attempt ${attempt}/${policy.delaysMs.length}): ${errorMessage}`,
    );
    try {
      await this.publishToRetry(
        delayMs,
        queue,
        msg,
        headers,
        originalRoutingKey,
        attempt,
        errorMessage,
        content,
      );
    } catch (publishErr) {
      this.logger.error(
        `Failed to schedule retry for queue "${queue}"; requeueing after backoff`,
        publishErr instanceof Error ? publishErr.stack : String(publishErr),
      );
      await delay(RETRY_PUBLISH_FAILURE_BACKOFF_MS);
      channel.nack(msg, false, true);
      return;
    }
    channel.ack(msg);
  }

  private async publishToRetry(
    delayMs: number,
    originQueue: string,
    msg: ConsumeMessage,
    existingHeaders: Record<string, unknown>,
    originalRoutingKey: string,
    attempt: number,
    errorMessage: string,
    content: Record<string, unknown>,
  ): Promise<void> {
    const headers = {
      ...withoutPublishId(existingHeaders),
      [HEADER_ATTEMPT]: attempt,
      [HEADER_ORIGIN_QUEUE]: originQueue,
      [HEADER_ORIGINAL_ROUTING_KEY]: originalRoutingKey,
      [HEADER_ERROR]: truncate(errorMessage),
      ...eventIdentityHeaders(content),
    };
    // routingKey = fila de origem: a fila de retry devolve à default
    // exchange usando essa mesma chave, que a entrega diretamente na fila
    // homônima ao expirar o TTL.
    await this.channel.publish(
      retryExchangeName(delayMs),
      originQueue,
      msg.content,
      {
        headers,
        persistent: true,
        contentType: msg.properties.contentType,
        ...traceProperties(msg),
      },
    );
  }

  private async publishToDlq(
    originQueue: string,
    msg: ConsumeMessage,
    existingHeaders: Record<string, unknown>,
    originalRoutingKey: string,
    attempts: number,
    errorMessage: string,
    content: Record<string, unknown>,
    reason: 'retries-exhausted' | 'indeterminate' = 'retries-exhausted',
  ): Promise<void> {
    const headers = {
      ...withoutPublishId(existingHeaders),
      [HEADER_ATTEMPT]: attempts,
      [HEADER_ORIGIN_QUEUE]: originQueue,
      [HEADER_ORIGINAL_ROUTING_KEY]: originalRoutingKey,
      [HEADER_ERROR]: truncate(errorMessage),
      [HEADER_DLQ_REASON]: reason,
      ...eventIdentityHeaders(content),
    };
    await this.channel.publish(DLX_NAME, originQueue, msg.content, {
      headers,
      persistent: true,
      contentType: msg.properties.contentType,
      ...traceProperties(msg),
    });
  }

  /**
   * Fecha canais e conexão depois que HTTP e gRPC pararam (o consumo já foi
   * encerrado por `stopConsuming`). Mensagens sem ack voltam à fila.
   */
  async onApplicationShutdown() {
    if (this.closed) return;
    this.closed = true;
    this.consuming = false;
    await Promise.all(
      this.subscriptions.map(({ wrapper }) =>
        wrapper?.close().catch(() => undefined),
      ),
    );
    this.subscriptions.length = 0;
    await this.opsChannel?.close().catch(() => undefined);
    this.opsChannel = undefined;
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close();
  }

  /**
   * Argumentos de fila (`x-dead-letter-exchange`, TTL, etc.) são imutáveis
   * após a criação. Redeclarar com valores diferentes causa 406
   * PRECONDITION_FAILED e derruba o canal — o amqp-connection-manager
   * reconecta em loop. Logamos uma mensagem acionável antes de
   * re-lançar, para o operador não ficar olhando reconexões mudas.
   */
  private logQueuePreconditionFailure(queue: string, err: unknown): void {
    if (!isPreconditionFailed(err)) return;
    this.logger.error(
      `Queue "${queue}" already exists with incompatible arguments ` +
        `(PRECONDITION_FAILED / 406). RabbitMQ refuses to change queue ` +
        `args in place. Local dev: \`docker compose rm -sf rabbitmq\` and ` +
        `\`docker volume rm <project>_rabbitmq-data\`, then \`bun run dev:up\` ` +
        `(the broker keeps queues in a volume). Persistent env: stop consumers, ` +
        `\`rabbitmqctl delete_queue ${queue}\` (and any \`tap-eda.retry.*\` ` +
        `queues if args also changed), then restart the service.`,
    );
  }
}

/** `CONSUMER_PREFETCH` (mensagens sem ack por fila), default 10. */
export function consumerPrefetch(): number {
  const raw = process.env.CONSUMER_PREFETCH;
  if (raw === undefined || raw.trim() === '') return DEFAULT_CONSUMER_PREFETCH;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_CONSUMER_PREFETCH;
}

function attemptOf(headers: Record<string, unknown>): number {
  const raw = headers[HEADER_ATTEMPT];
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** messageId e timestamp da publicação original seguem no retry e na DLQ. */
function traceProperties(
  msg: ConsumeMessage,
): Pick<Options.Publish, 'messageId' | 'timestamp'> {
  const { messageId, timestamp } = msg.properties as {
    messageId?: string;
    timestamp?: number;
  };
  return {
    ...(messageId !== undefined ? { messageId } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
  };
}

function withoutPublishId(
  headers: Record<string, unknown>,
): Record<string, unknown> {
  const rest = { ...headers };
  delete rest[HEADER_PUBLISH_ID];
  return rest;
}

function eventIdentityHeaders(
  content: Record<string, unknown>,
): Record<string, unknown> {
  const headers: Record<string, unknown> = {};
  if (typeof content?.eventId === 'string') headers[HEADER_EVENT_ID] = content.eventId;
  if (typeof content?.eventType === 'string')
    headers[HEADER_EVENT_TYPE] = content.eventType;
  if (typeof content?.correlationId === 'string')
    headers[HEADER_CORRELATION_ID] = content.correlationId;
  return headers;
}

function eventIdOf(content: Record<string, unknown>): string {
  return typeof content?.eventId === 'string' ? content.eventId : '?';
}

function eventTypeOf(content: Record<string, unknown>): string {
  return typeof content?.eventType === 'string' ? content.eventType : '?';
}

function correlationIdOf(content: Record<string, unknown>): string {
  return typeof content?.correlationId === 'string' ? content.correlationId : '?';
}

function truncate(message: string): string {
  return message.length > MAX_ERROR_HEADER_LENGTH
    ? message.slice(0, MAX_ERROR_HEADER_LENGTH)
    : message;
}

type Subscription = {
  queue: string;
  wrapper?: ChannelWrapper;
  /** Canal e tag do consumo atual; trocam a cada reconexão. */
  channel?: ConfirmChannel;
  consumerTag?: string;
};

type AckChannel = Pick<ConfirmChannel, 'ack' | 'nack'>;

/**
 * Um handler que termina depois do prazo do shutdown encontra o canal
 * fechado: o ack/nack lançaria e viraria unhandled rejection. A mensagem
 * já voltou à fila com o fechamento do canal.
 */
function tolerantAcks(channel: ConfirmChannel, logger: Logger): AckChannel {
  const guard = (op: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      logger.warn(`${op} skipped: ${(err as Error).message}`);
    }
  };
  return {
    ack: (...args) => guard('ack', () => channel.ack(...args)),
    nack: (...args) => guard('nack', () => channel.nack(...args)),
  };
}

/** Resolve `true` se `work` terminar antes de `ms`, senão `false`. */
async function settleBefore(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, ms));
  });
  try {
    return await Promise.race([work.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPreconditionFailed(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 406 || code === 'PRECONDITION_FAILED';
}
