import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { OAuth2Client } from 'google-auth-library';
import { db } from '../db.ts';
import { requireAuth, requireCsrfProtection, type AuthenticatedRequest } from '../middleware.ts';
import {
  PENDING_LINK_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  getRedirectUri,
  getSessionCookieOptions,
  isSafeImageUrl,
  renderOAuthCallbackHtml,
  revokeJwt,
  sanitizeUser,
  signAuthJwt,
  signPendingLinkToken,
  verifyAuthJwt,
  verifyPendingLinkToken,
} from '../security.ts';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' },
});

function isSecureCookieRequest(req: { secure?: boolean; headers?: Record<string, unknown> }): boolean {
  if (process.env['NODE_ENV'] === 'production') return true;
  if (req.secure) return true;
  const proto = req.headers?.['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.includes('https')) return true;
  const appUrl = process.env['APP_URL'] || '';
  return appUrl.startsWith('https://');
}

function getGoogleOAuthConfig() {
  const clientId = process.env['GOOGLE_CLIENT_ID']?.trim() || '';
  const clientSecret = process.env['GOOGLE_CLIENT_SECRET']?.trim() || '';
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

async function verifyGoogleIdToken(idToken: string, clientId: string) {
  const client = new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({
    idToken,
    audience: clientId,
  });
  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email) {
    throw new Error('Google token missing required identity claims.');
  }
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Invalid Google token issuer.');
  }
  if (payload.email_verified !== true) {
    throw new Error('Google account email is not verified.');
  }
  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name || payload.email.split('@')[0],
    picture: payload.picture,
  };
}

export function createAuthRouter(): Router {
  const router = Router();

  // POST /api/auth/register
  router.post('/api/auth/register', authLimiter, requireCsrfProtection, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const name = typeof body['name'] === 'string' ? body['name'].trim() : '';
      const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
      const password = typeof body['password'] === 'string' ? body['password'] : '';
      const photoURL = typeof body['photoURL'] === 'string' ? body['photoURL'].trim() : '';

      if (!name || name.length < 2 || name.length > 100) {
        res.status(400).json({ error: 'Name must be between 2 and 100 characters.' });
        return;
      }
      if (!email || !EMAIL_REGEX.test(email) || email.length > 254) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }
      if (password.length < 6 || !/[A-Z]/.test(password) || !/[a-z]/.test(password)) {
        res.status(400).json({
          error: 'Password must be at least 6 characters and include both uppercase and lowercase letters.',
        });
        return;
      }
      if (photoURL && !isSafeImageUrl(photoURL)) {
        res.status(400).json({ error: 'Profile photo URL must use a valid http:// or https:// address.' });
        return;
      }

      const existing = await db.findUserByEmail(email);
      if (existing) {
        res.status(409).json({ error: 'An account with this email address already exists.' });
        return;
      }

      const passwordHash = await bcrypt.hash(password, 12);
      const user = await db.createUser({
        name,
        email,
        photoURL: photoURL || undefined,
        role: 'user',
        authProvider: 'local',
        emailVerified: false,
        passwordHash,
      });

      res.status(201).json({ user: sanitizeUser(user) });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'DUPLICATE_EMAIL') {
        res.status(409).json({ error: 'An account with this email address already exists.' });
        return;
      }
      console.error('Register error:', err);
      res.status(500).json({ error: 'Registration failed. Please try again.' });
    }
  });

  // POST /api/auth/login
  router.post('/api/auth/login', authLimiter, requireCsrfProtection, async (req, res) => {
    try {
      const body = req.body as Record<string, unknown>;
      const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
      const password = typeof body['password'] === 'string' ? body['password'] : '';

      if (!email || !EMAIL_REGEX.test(email) || !password) {
        res.status(400).json({ error: 'Valid email and password are required.' });
        return;
      }

      const user = await db.findUserByEmail(email);
      if (!user) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (!user.passwordHash) {
        res.status(401).json({
          error: 'This account uses Google Sign-In. Please continue with Google.',
        });
        return;
      }

      const validPassword = await bcrypt.compare(password, user.passwordHash);
      if (!validPassword) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const { token } = signAuthJwt({ userId: user._id, email: user.email, role: user.role });
      const cookieOpts = getSessionCookieOptions(isSecureCookieRequest(req));
      res.cookie(SESSION_COOKIE_NAME, token, {
        ...cookieOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.json({ user: sanitizeUser(user) });
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'Login failed. Please try again.' });
    }
  });

  // GET /api/auth/me
  router.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // POST /api/auth/logout
  router.post('/api/auth/logout', requireCsrfProtection, (req: AuthenticatedRequest, res) => {
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;

    for (const token of [cookieToken, bearerToken]) {
      if (token) {
        const decoded = verifyAuthJwt(token);
        if (decoded) {
          revokeJwt(decoded.jti, decoded.exp);
        }
      }
    }

    const cookieOpts = getSessionCookieOptions(isSecureCookieRequest(req));
    res.clearCookie(SESSION_COOKIE_NAME, cookieOpts);
    res.clearCookie(PENDING_LINK_COOKIE_NAME, cookieOpts);
    res.json({ ok: true });
  });

  // GET /api/auth/google/status (check whether Google OAuth credentials are configured)
  router.get('/api/auth/google/status', (_req, res) => {
    const { configured } = getGoogleOAuthConfig();
    res.json({
      configured,
      redirectUri: getRedirectUri('/auth/callback'),
    });
  });

  // GET /api/auth/google/url
  router.get('/api/auth/google/url', authLimiter, (req, res) => {
    const { clientId, configured } = getGoogleOAuthConfig();
    if (!configured) {
      res.status(503).json({
        error:
          'Google OAuth is not configured on the server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in environment variables.',
      });
      return;
    }

    const { state, nonce, codeChallenge } = createOAuthState();
    const isSecure = isSecureCookieRequest(req);
    res.cookie(STATE_COOKIE_NAME, nonce, {
      httpOnly: true,
      secure: isSecure,
      sameSite: (isSecure ? 'none' : 'lax') as 'none' | 'lax',
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });

    res.json({ url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}` });
  });

  // GET /auth/callback and /auth/callback/
  router.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const errorParam = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    const isSecure = isSecureCookieRequest(req);
    res.clearCookie(STATE_COOKIE_NAME, {
      httpOnly: true,
      secure: isSecure,
      sameSite: (isSecure ? 'none' : 'lax') as 'none' | 'lax',
      path: '/auth/callback',
    });

    if (errorParam) {
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthCallbackHtml({
            type: 'OAUTH_AUTH_ERROR',
            error: errorParam === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google sign-in failed.',
          })
        );
      return;
    }

    const stateCheck = consumeOAuthState(state, stateNonce);
    if (!code || !stateCheck.valid) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_ERROR', error: 'Invalid or expired OAuth state.' }));
      return;
    }

    const { clientId, clientSecret, configured } = getGoogleOAuthConfig();
    if (!configured) {
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_ERROR', error: 'Google OAuth is not configured.' }));
      return;
    }

    try {
      const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: getRedirectUri('/auth/callback'),
          code_verifier: stateCheck.codeVerifier,
        }),
      });

      const tokenData = (await tokenResp.json()) as { id_token?: string; error?: string };
      if (!tokenResp.ok || !tokenData.id_token) {
        throw new Error(tokenData.error || 'Failed to exchange Google authorization code.');
      }

      const googleIdentity = await verifyGoogleIdToken(tokenData.id_token, clientId);
      const cookieOpts = getSessionCookieOptions(isSecure);

      // 1. Check by verified Google subject ID first
      let user = await db.findUserByGoogleSub(googleIdentity.sub);

      if (!user) {
        // 2. Check if an account exists with the same email
        const existingByEmail = await db.findUserByEmail(googleIdentity.email);
        if (existingByEmail) {
          if (existingByEmail.authProvider === 'local' && !existingByEmail.googleSub) {
            // Require password reauthentication before linking Google identity to existing local account
            const pendingToken = signPendingLinkToken({
              email: googleIdentity.email,
              googleSub: googleIdentity.sub,
              name: googleIdentity.name,
              photoURL: googleIdentity.picture,
            });
            res.cookie(PENDING_LINK_COOKIE_NAME, pendingToken, {
              ...cookieOpts,
              maxAge: 10 * 60 * 1000,
            });
            res
              .status(200)
              .type('html')
              .send(renderOAuthCallbackHtml({ type: 'OAUTH_LINK_REQUIRED', email: googleIdentity.email }));
            return;
          }
          user = existingByEmail;
        } else {
          // 3. Create new verified Google user
          user = await db.createUser({
            name: googleIdentity.name,
            email: googleIdentity.email,
            photoURL: googleIdentity.picture,
            role: 'user',
            authProvider: 'google',
            googleSub: googleIdentity.sub,
            emailVerified: true,
          });
        }
      }

      const { token } = signAuthJwt({ userId: user._id, email: user.email, role: user.role });
      res.cookie(SESSION_COOKIE_NAME, token, {
        ...cookieOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.status(200).type('html').send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_SUCCESS' }));
    } catch (err) {
      console.error('Google OAuth callback verification error:', err);
      res
        .status(401)
        .type('html')
        .send(renderOAuthCallbackHtml({ type: 'OAUTH_AUTH_ERROR', error: 'Google token verification failed.' }));
    }
  });

  // POST /api/auth/google/token (Direct Google ID Token verification endpoint)
  router.post('/api/auth/google/token', authLimiter, requireCsrfProtection, async (req, res) => {
    const { clientId, configured } = getGoogleOAuthConfig();
    if (!configured) {
      res.status(503).json({ error: 'Google OAuth is not configured on the server.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const idToken = typeof body['idToken'] === 'string' ? body['idToken'].trim() : '';
    if (!idToken) {
      res.status(400).json({ error: 'Google ID token is required.' });
      return;
    }

    try {
      const googleIdentity = await verifyGoogleIdToken(idToken, clientId);
      const cookieOpts = getSessionCookieOptions(isSecureCookieRequest(req));

      let user = await db.findUserByGoogleSub(googleIdentity.sub);
      if (!user) {
        const existingByEmail = await db.findUserByEmail(googleIdentity.email);
        if (existingByEmail) {
          if (existingByEmail.authProvider === 'local' && !existingByEmail.googleSub) {
            const pendingToken = signPendingLinkToken({
              email: googleIdentity.email,
              googleSub: googleIdentity.sub,
              name: googleIdentity.name,
              photoURL: googleIdentity.picture,
            });
            res.cookie(PENDING_LINK_COOKIE_NAME, pendingToken, {
              ...cookieOpts,
              maxAge: 10 * 60 * 1000,
            });
            res.status(409).json({
              linkRequired: true,
              email: googleIdentity.email,
              error: 'An email/password account already exists for this email. Confirm your password to link Google Sign-In.',
            });
            return;
          }
          user = existingByEmail;
        } else {
          user = await db.createUser({
            name: googleIdentity.name,
            email: googleIdentity.email,
            photoURL: googleIdentity.picture,
            role: 'user',
            authProvider: 'google',
            googleSub: googleIdentity.sub,
            emailVerified: true,
          });
        }
      }

      const { token } = signAuthJwt({ userId: user._id, email: user.email, role: user.role });
      res.cookie(SESSION_COOKIE_NAME, token, {
        ...cookieOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.json({ user: sanitizeUser(user) });
    } catch (err) {
      console.error('Google ID token verification error:', err);
      res.status(401).json({ error: 'Invalid or expired Google ID token.' });
    }
  });

  // POST /api/auth/google/link (Password reauthentication to safely link Google account to existing local user)
  router.post('/api/auth/google/link', authLimiter, requireCsrfProtection, async (req, res) => {
    try {
      const pendingToken = req.cookies?.[PENDING_LINK_COOKIE_NAME] as string | undefined;
      if (!pendingToken) {
        res.status(400).json({ error: 'No pending Google account link session found.' });
        return;
      }

      const pending = verifyPendingLinkToken(pendingToken);
      if (!pending) {
        res.status(401).json({ error: 'Pending link session expired. Please sign in with Google again.' });
        return;
      }

      const body = req.body as Record<string, unknown>;
      const password = typeof body['password'] === 'string' ? body['password'] : '';
      if (!password) {
        res.status(400).json({ error: 'Current account password is required to link Google Sign-In.' });
        return;
      }

      const user = await db.findUserByEmail(pending.email);
      if (!user || !user.passwordHash) {
        res.status(404).json({ error: 'Local account not found.' });
        return;
      }

      const validPassword = await bcrypt.compare(password, user.passwordHash);
      if (!validPassword) {
        res.status(401).json({ error: 'Incorrect password. Account linking cancelled.' });
        return;
      }

      const linked = await db.linkGoogleAccount(user._id, pending.googleSub, pending.photoURL);
      if (!linked) {
        res.status(500).json({ error: 'Failed to link Google account.' });
        return;
      }

      const cookieOpts = getSessionCookieOptions(isSecureCookieRequest(req));
      res.clearCookie(PENDING_LINK_COOKIE_NAME, cookieOpts);

      const { token } = signAuthJwt({ userId: linked._id, email: linked.email, role: linked.role });
      res.cookie(SESSION_COOKIE_NAME, token, {
        ...cookieOpts,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      res.json({ user: sanitizeUser(linked) });
    } catch (err) {
      console.error('Google account link error:', err);
      res.status(500).json({ error: 'Failed to link Google account.' });
    }
  });

  return router;
}
