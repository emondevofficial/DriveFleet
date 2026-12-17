import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { SafeUser, UserRecord } from './types.ts';

export const SESSION_COOKIE_NAME = 'drivefleet_session';
export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const PENDING_LINK_COOKIE_NAME = 'drivefleet_pending_link';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const MAX_REVOKED_TOKENS = 10000;

interface PendingStateEntry {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

const globalSec = globalThis as typeof globalThis & {
  __dfJwtSecret?: string;
  __dfOAuthStates?: Map<string, PendingStateEntry>;
  __dfRevokedJtis?: Map<string, number>;
};

const pendingStates = (globalSec.__dfOAuthStates ??= new Map());
const revokedJtis = (globalSec.__dfRevokedJtis ??= new Map());

export function getJwtSecret(): string {
  const configured = process.env['JWT_SECRET']?.trim();
  if (configured) return configured;
  if (!globalSec.__dfJwtSecret) {
    globalSec.__dfJwtSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalSec.__dfJwtSecret;
}

export function getAppUrl(): string {
  const vercelHost =
    process.env['VERCEL_PROJECT_PRODUCTION_URL']?.trim() || process.env['VERCEL_URL']?.trim();
  const raw =
    process.env['APP_URL']?.trim() ||
    (vercelHost ? `https://${vercelHost}` : `http://localhost:${process.env['PORT'] || 3000}`);
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  const expected = getExpectedOrigin();
  if (originHeader === expected) return true;
  const port = process.env['PORT'] || '3000';
  if (
    process.env['NODE_ENV'] !== 'production' &&
    (originHeader === `http://localhost:${port}` || originHeader === `http://127.0.0.1:${port}`)
  ) {
    return true;
  }
  return false;
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isValidObjectId(id: string): boolean {
  return /^[a-fA-F0-9]{24}$/.test(id);
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/images/') && !trimmed.includes('..')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function containsMongoOperator(input: unknown, depth = 0): boolean {
  if (depth > 8 || input === null || typeof input !== 'object') return false;
  if (Array.isArray(input)) {
    return input.some((item) => containsMongoOperator(item, depth + 1));
  }
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (key.startsWith('$') || key.includes('.')) {
      return true;
    }
    if (containsMongoOperator(val, depth + 1)) {
      return true;
    }
  }
  return false;
}

export function sanitizeUser(user: UserRecord): SafeUser {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    photoURL: user.photoURL,
    role: user.role,
    authProvider: user.authProvider,
    createdAt: user.createdAt,
  };
}

export interface AuthTokenPayload {
  userId: string;
  email: string;
  role: 'user' | 'admin';
  jti: string;
  exp?: number;
}

export function signAuthJwt(payload: { userId: string; email: string; role: 'user' | 'admin' }): {
  token: string;
  jti: string;
} {
  const jti = crypto.randomUUID();
  const token = jwt.sign(
    {
      userId: payload.userId,
      email: payload.email,
      role: payload.role,
      jti,
    },
    getJwtSecret(),
    { algorithm: 'HS256', expiresIn: '7d' }
  );
  return { token, jti };
}

export function verifyAuthJwt(token: string): AuthTokenPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as AuthTokenPayload;
    if (!decoded?.userId || !decoded?.jti) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [key, exp] of revokedJtis.entries()) {
      if (exp <= nowSec) revokedJtis.delete(key);
    }
    if (revokedJtis.has(decoded.jti)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function revokeJwt(jti: string | undefined, exp?: number): void {
  if (!jti) return;
  const nowSec = Math.floor(Date.now() / 1000);
  while (revokedJtis.size >= MAX_REVOKED_TOKENS) {
    const oldest = revokedJtis.keys().next().value;
    if (!oldest) break;
    revokedJtis.delete(oldest);
  }
  revokedJtis.set(jti, exp && exp > nowSec ? exp : nowSec + 7 * 24 * 60 * 60);
}

export function signPendingLinkToken(payload: {
  email: string;
  googleSub: string;
  name: string;
  photoURL?: string;
}): string {
  return jwt.sign({ ...payload, purpose: 'google_link' }, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: '10m',
  });
}

export function verifyPendingLinkToken(token: string): {
  email: string;
  googleSub: string;
  name: string;
  photoURL?: string;
} | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as {
      purpose?: string;
      email?: string;
      googleSub?: string;
      name?: string;
      photoURL?: string;
    };
    if (decoded.purpose !== 'google_link' || !decoded.email || !decoded.googleSub || !decoded.name) {
      return null;
    }
    return {
      email: decoded.email,
      googleSub: decoded.googleSub,
      name: decoded.name,
      photoURL: decoded.photoURL,
    };
  } catch {
    return null;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64UrlSha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('base64url');
}

export function createOAuthState(): {
  state: string;
  nonce: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = base64UrlSha256(codeVerifier);

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });

  return { state, nonce, codeChallenge };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { valid: true; codeVerifier: string } | { valid: false } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return { valid: false };
  }

  return { valid: true, codeVerifier: entry.codeVerifier };
}

export function getSessionCookieOptions(reqSecureOrProd: boolean) {
  return {
    httpOnly: true,
    secure: reqSecureOrProd,
    sameSite: (reqSecureOrProd ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
  };
}

export function renderOAuthCallbackHtml(
  payload:
    | { type: 'OAUTH_AUTH_SUCCESS' }
    | { type: 'OAUTH_LINK_REQUIRED'; email: string }
    | { type: 'OAUTH_AUTH_ERROR'; error: string }
): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText =
    payload.type === 'OAUTH_AUTH_SUCCESS'
      ? 'Authentication successful. This window will close automatically.'
      : payload.type === 'OAUTH_LINK_REQUIRED'
      ? 'Account confirmation required. Returning to DriveFleet...'
      : 'Authentication could not be completed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>DriveFleet Google Sign-In</title></head>
  <body style="font-family:system-ui,sans-serif;padding:24px;text-align:center;color:#0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = msg.type === 'OAUTH_AUTH_SUCCESS' ? '/' : '/login';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
