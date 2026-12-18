import { isDevEnv } from '../auth/jwt-secret';

/**
 * `REALTIME_MONITOR_ENABLED`: `true`/`false` explícitos valem; sem valor, o
 * monitor (stream completa) fica ligado só em development/test (ADR-013).
 */
export function isMonitorEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.REALTIME_MONITOR_ENABLED?.trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return isDevEnv(env);
}
