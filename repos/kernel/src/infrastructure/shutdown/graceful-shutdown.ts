import { INestApplicationContext, Logger } from '@nestjs/common';
import { ShutdownCoordinator, shutdownTimeoutMs } from './shutdown-coordinator';

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Liga os hooks de shutdown do Nest para SIGTERM/SIGINT. No primeiro sinal,
 * marca o coordenador como `draining` e arma a saída forçada ao estourar
 * SHUTDOWN_TIMEOUT_MS. `useProcessExit` encerra o processo ao final mesmo
 * como PID 1 num container, onde o re-envio do sinal seria ignorado.
 * Chamar no `main.ts`, antes de `listen`.
 */
export function enableGracefulShutdown(app: INestApplicationContext): void {
  const logger = new Logger('GracefulShutdown');
  const coordinator = findCoordinator(app);
  const timeoutMs = shutdownTimeoutMs();
  let started = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (started) return;
    started = true;
    logger.log(`${signal} received; shutdown limit ${timeoutMs}ms`);
    coordinator?.begin(signal);
    setTimeout(() => {
      logger.error(`Shutdown exceeded ${timeoutMs}ms; forcing exit`);
      process.exit(1);
    }, timeoutMs).unref();
  };
  // Antes do Nest: o draining vale desde o primeiro onModuleDestroy.
  for (const signal of SIGNALS) process.once(signal, onSignal);
  app.enableShutdownHooks([...SIGNALS], { useProcessExit: true });
}

function findCoordinator(
  app: INestApplicationContext,
): ShutdownCoordinator | undefined {
  try {
    return app.get(ShutdownCoordinator, { strict: false });
  } catch {
    return undefined;
  }
}
