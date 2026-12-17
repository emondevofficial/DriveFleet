import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { db } from './server/db.ts';
import { blockNoSqlInjection } from './server/middleware.ts';
import { isAllowedOrigin } from './server/security.ts';
import { createAuthRouter } from './server/routes/auth.ts';
import { createCarsRouter } from './server/routes/cars.ts';
import { createBookingsRouter } from './server/routes/bookings.ts';

export function createApiApp() {
  const app = express();

  // Required behind reverse proxies (Nginx / Render / Cloud Run) for Secure cookies & rate limiting
  app.set('trust proxy', 1);

  // Security headers (frameguard disabled to preserve AI Studio iframe preview compatibility)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  // Strict origin-checked CORS (never wildcard '*' for authenticated endpoints)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(blockNoSqlInjection);

  // Health check endpoint
  app.get('/api/health', async (_req, res) => {
    try {
      const dbStatus = await db.ping();
      res.json({
        ok: true,
        database: dbStatus.mode,
        mongodbConfigured: db.isMongoConfigured(),
        googleOAuthConfigured: Boolean(
          process.env['GOOGLE_CLIENT_ID']?.trim() && process.env['GOOGLE_CLIENT_SECRET']?.trim()
        ),
      });
    } catch (err) {
      console.error('Health check failed:', err);
      res.status(503).json({ ok: false, error: 'Database connection unavailable.' });
    }
  });

  // Feature routers
  app.use(createAuthRouter());
  app.use(createCarsRouter());
  app.use(createBookingsRouter());

  // JSON 404 for unknown API paths
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Safe global error handler (never expose internal stack traces)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

async function startServer() {
  const app = createApiApp();
  const port = Number(process.env['PORT'] || 3000);

  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`DriveFleet server running on http://0.0.0.0:${port}`);
  });
}

const entryUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === entryUrl) {
  startServer().catch((err) => {
    console.error('Failed to start DriveFleet server:', err);
    process.exit(1);
  });
}
