import { apiFetch, setCsrfToken } from './api';

let currentUsername: string | null = null;

export function getAuthUsername(): string | null {
  return currentUsername;
}

export interface AuthFeatures {
  shell: boolean;
  hostShell: boolean;
  guestAdmin: boolean;
  npmWrite: boolean;
  pbsAdmin: boolean;
}

export interface AuthMe {
  enabled: boolean;
  authenticated: boolean;
  username?: string;
  csrfToken?: string | null;
  expiresAt?: string;
  totpRequired: boolean;
  features: AuthFeatures;
}

export interface LoginResponse {
  ok: boolean;
  user: string;
  csrfToken: string;
  expiresAt: string;
}

export async function fetchAuthMe(): Promise<AuthMe> {
  const me = await apiFetch<AuthMe>('/api/v1/auth/me');
  if (me.authenticated && me.csrfToken) setCsrfToken(me.csrfToken);
  else setCsrfToken(null);
  currentUsername = me.authenticated && me.username ? me.username : null;
  return me;
}

export async function loginRequest(
  username: string,
  password: string,
  totp: string,
): Promise<LoginResponse> {
  const res = await apiFetch<LoginResponse>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password, ...(totp ? { totp } : {}) }),
  });
  setCsrfToken(res.csrfToken);
  currentUsername = res.user;
  return res;
}

export async function logoutRequest(): Promise<void> {
  try {
    await apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' });
  } finally {
    setCsrfToken(null);
    currentUsername = null;
  }
}

export async function verifyCredentials(password: string, totp: string): Promise<void> {
  await apiFetch<{ ok: boolean }>('/api/v1/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ password, ...(totp ? { totp } : {}) }),
  });
}
