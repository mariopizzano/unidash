export type Level = 'debug' | 'info' | 'warn' | 'error';

const weight: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

/**
 * One-line JSON logger: readable by journald and `jq`.
 * Zero dependencies; pino can be added later if needed.
 */
export function createLogger(level: Level = 'info'): Logger {
  const min = weight[level];

  function emit(l: Level, msg: string, fields?: Record<string, unknown>): void {
    if (weight[l] < min) return;
    const record = { ts: new Date().toISOString(), level: l, msg, ...fields };
    const line = JSON.stringify(record, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message } : v));
    if (l === 'error' || l === 'warn') console.error(line);
    else console.log(line);
  }

  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}

export function parseLevel(value: string | undefined): Level {
  return value === 'debug' || value === 'warn' || value === 'error' ? value : 'info';
}
