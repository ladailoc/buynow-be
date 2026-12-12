import cors from 'cors';
import express, { type Express, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { appConfig } from './config.js';
import { createCatalogRouter } from './routes/catalog.js';
import { createOrdersRouter } from './routes/orders.js';
import { createPaymentsRouter } from './routes/payments.js';

export function createApp(db: DatabaseSync): Express {
  const app = express();

  app.use(
    cors({
      origin: appConfig.corsOrigin
        .split(',')
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean),
    })
  );

  app.use(
    express.json({
      verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api', createCatalogRouter(db));
  app.use('/api', createOrdersRouter(db));
  app.use('/api', createPaymentsRouter(db));

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: 'Lỗi hệ thống nội bộ.' });
  });

  return app;
}
