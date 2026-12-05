// Calls to the SAZO API (same origin, /v1). The access token lives only in memory; the refresh token is
// kept on the phone so the mechanic stays signed in between days. 401 → refresh once → retry.
import { kv } from './db';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail?: string, readonly errors: unknown[] = []) {
    super(detail ?? code);
  }
}
/** No signal. Work continues on the phone and syncs later. */
export class OfflineError extends Error {
  constructor() { super('offline'); }
}

interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
let access: string | undefined;
let refreshing: Promise<boolean> | undefined;
const listeners = new Set<(signedIn: boolean) => void>();
export const onAuthChange = (fn: (signedIn: boolean) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

async function raw(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`/v1${path}`, init);
  } catch {
    throw new OfflineError();
  }
}

async function store(t: Tokens): Promise<void> {
  access = t.accessToken;
  await kv.set('refreshToken', t.refreshToken);
  await kv.del('signedOutIdle');
}

/** Swap the refresh token for new tokens. Only one refresh runs at a time. */
export function refresh(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const token = await kv.get<string>('refreshToken');
      if (!token) return false;
      const res = await raw('/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: token }) });
      if (res.status === 409) { await new Promise((r) => setTimeout(r, 600)); return !!access; } // another tab refreshed
      if (!res.ok) {
        // Logged out after 4 hours without activity: the log-in screen says why. Drafts stay on the phone.
        const code = ((await res.json().catch(() => ({}))) as { code?: string }).code;
        if (code === 'session_idle') await kv.set('signedOutIdle', true);
        await kv.del('refreshToken');
        access = undefined;
        listeners.forEach((l) => l(false));
        return false;
      }
      await store(await res.json());
      return true;
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

export async function request<T>(path: string, opts: { method?: string; body?: unknown; org?: string; headers?: Record<string, string>; rawBody?: Blob } = {}): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
    if (access) headers.Authorization = `Bearer ${access}`;
    if (opts.org) headers['X-Organisation-Id'] = opts.org;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    return raw(path, { method: opts.method ?? 'GET', headers, body: opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)) });
  };
  let res = await send();
  if (res.status === 401 && (await refresh())) res = await send();
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new ApiError(res.status, data?.code ?? `http_${res.status}`, data?.detail, data?.errors ?? []);
  return data as T;
}

type Channel = 'sms' | 'email' | 'authenticator' | 'password';
type LoginResult = (Tokens & { status: 'signed_in'; deviceToken?: string })
  | { status: 'second_step'; challengeId: string; channel: Channel; sentTo?: string }
  | { status: 'add_phone'; setupToken: string }
  | { status: 'setup_authenticator'; setupToken: string };
/**
 * What the log-in still needs (D-145): a second step on a new phone; adding a phone when the account has none;
 * or, for SAZO staff, setting up an authenticator app (done on the SAZO website).
 */
export type NextStep =
  | { kind: 'second'; challengeId: string; channel: Channel; sentTo?: string }
  | { kind: 'add_phone'; setupToken: string }
  | { kind: 'setup_authenticator' };
export type SecondStep = Extract<NextStep, { kind: 'second' }>;

/** A remembered device skips the second step for 90 days. Kept on this phone only. */
async function finish(r: LoginResult): Promise<NextStep | undefined> {
  if (r.status === 'second_step') return { kind: 'second', challengeId: r.challengeId, channel: r.channel, sentTo: r.sentTo };
  if (r.status === 'add_phone') return { kind: 'add_phone', setupToken: r.setupToken };
  if (r.status === 'setup_authenticator') return { kind: 'setup_authenticator' };
  if (r.deviceToken) await kv.set('deviceToken', r.deviceToken);
  await store(r);
  listeners.forEach((l) => l(true));
  return undefined;
}

/** Log in only: staff accounts are created by their manager (D-109). Unknown numbers get `no_account`. */
export async function requestCode(phone: string): Promise<void> {
  await request('/auth/otp/request', { method: 'POST', body: { phone, intent: 'login' } });
}

export async function verifyCode(phone: string, code: string): Promise<NextStep | undefined> {
  return finish(await request<LoginResult>('/auth/otp/verify', { method: 'POST', body: { phone, code, deviceToken: await kv.get<string>('deviceToken') } }));
}

export async function passwordLogin(email: string, password: string): Promise<NextStep | undefined> {
  return finish(await request<LoginResult>('/auth/password/sign-in', { method: 'POST', body: { email, password, deviceToken: await kv.get<string>('deviceToken') } }));
}

export async function secondStep(challengeId: string, code: string, rememberDevice: boolean): Promise<NextStep | undefined> {
  return finish(await request<LoginResult>('/auth/second-step', { method: 'POST', body: { challengeId, code, rememberDevice } }));
}

/** An account with no phone adds one before going in: a code is texted to it. */
export async function addPhone(setupToken: string, phone: string): Promise<{ sentTo: string }> {
  return request('/auth/phone/add', { method: 'POST', body: { setupToken, phone } });
}

export async function confirmPhone(setupToken: string, phone: string, code: string): Promise<NextStep | undefined> {
  return finish(await request<LoginResult>('/auth/phone/confirm', { method: 'POST', body: { setupToken, phone, code } }));
}

export async function signOut(): Promise<void> {
  await request('/auth/sign-out', { method: 'POST' }).catch(() => undefined);
  access = undefined;
}

/**
 * Opened from the SAZO website just after logging in there (5 Dec 2026): the address carries a one-time code
 * (#handoff=…) that SAZO swaps for this app's own session, so the person does not log in twice. The code is taken
 * out of the address at once; it works once, within a minute. False when there is no code or it no longer works.
 */
async function takeHandoff(): Promise<boolean> {
  const code = /(?:^#|&)handoff=([A-Za-z0-9_-]{20,100})/.exec(location.hash)?.[1];
  if (!code) return false;
  history.replaceState(null, '', `${location.pathname}${location.search}#/`);
  try {
    const r = await request<LoginResult>('/auth/handoff/redeem', { method: 'POST', body: { code } });
    return (await finish(r)) === undefined;
  } catch {
    return false;
  }
}

/** On start: signed in if a refresh token is stored (works offline too — the API is asked when there's signal). */
export async function restoreSession(): Promise<'signed_in' | 'signed_out' | 'offline_signed_in'> {
  if (await takeHandoff()) return 'signed_in';
  if (!(await kv.get<string>('refreshToken'))) return 'signed_out';
  try {
    return (await refresh()) ? 'signed_in' : 'signed_out';
  } catch (err) {
    if (err instanceof OfflineError) return 'offline_signed_in';
    throw err;
  }
}
