import type { ProviderType } from './types.js';

export type ErrorKind = 'auth' | 'network' | 'http' | 'parse' | 'disabled' | 'unknown';

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly kind: ErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return JSON.stringify(e);
}

export function errorKind(e: unknown): ErrorKind {
  return e instanceof ProviderError ? e.kind : 'unknown';
}

export function isProviderType(value: string): value is ProviderType {
  return value === 'pve' || value === 'pbs' || value === 'ssh-host';
}
