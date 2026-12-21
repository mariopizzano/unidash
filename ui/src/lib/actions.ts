import type { ActionCreation, ActionParams, ActionRecord, ActionType } from '../types';
import { apiFetch } from './api';

export interface ActionInput {
  type: ActionType;
  uid: string;
  params?: ActionParams;
}

export function createAction(input: ActionInput): Promise<ActionCreation> {
  return apiFetch<ActionCreation>('/api/v1/actions', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function confirmAction(id: string, token: string): Promise<{ action: ActionRecord }> {
  return apiFetch<{ action: ActionRecord }>(`/api/v1/actions/${encodeURIComponent(id)}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export function getAction(id: string): Promise<{ action: ActionRecord }> {
  return apiFetch<{ action: ActionRecord }>(`/api/v1/actions/${encodeURIComponent(id)}`);
}
