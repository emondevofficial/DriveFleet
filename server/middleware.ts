import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';
import {
  SESSION_COOKIE_NAME,
  containsMongoOperator,
  isAllowedOrigin,
  verifyAuthJwt,
} from './security.ts';
import type { SafeUser } from './types.ts';
import { sanitizeUser } from './security.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: SafeUser;
  authJti?: string;
  authExp?: number;
}

export function blockNoSqlInjection(req: Request, res: Response, next: NextFunction): void {
  if (containsMongoOperator(req.body) || containsMongoOperator(req.query)) {
    res.status(400).json({ error: 'Invalid characters or query operators in request.' });
    return;
  }
  next();
}

export function requireCsrfProtection(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin) {
    if (!isAllowedOrigin(origin)) {
      res.status(403).json({ error: 'Forbidden request origin.' });
      return;
    }
    next();
    return;
  }

  // When Origin is omitted (e.g., direct non-browser API client), require explicit X-Requested-With or Bearer header
  const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  const hasBearer =
    typeof req.headers.authorization === 'string' &&
    req.headers.authorization.startsWith('Bearer ');
  if (!hasCustomHeader && !hasBearer) {
    res.status(403).json({ error: 'Missing required CSRF protection headers.' });
    return;
  }
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;

    const token = cookieToken || bearerToken;
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const payload = verifyAuthJwt(token);
    if (!payload) {
      res.status(401).json({ error: 'Session is invalid or expired. Please sign in again.' });
      return;
    }

    const user = await db.findUserById(payload.userId);
    if (!user) {
      res.status(401).json({ error: 'Account no longer exists.' });
      return;
    }

    req.authUser = sanitizeUser(user);
    req.authJti = payload.jti;
    req.authExp = payload.exp;
    next();
  } catch (err) {
    console.error('Auth verification error:', err);
    res.status(500).json({ error: 'Authentication verification failed.' });
  }
}
