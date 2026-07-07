import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { apiRouter } from './routes/api.js';
import { webRouter } from './routes/web.js';
import { licenses } from './services/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.locals.appUrl = config.appUrl;
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://cdn.tailwindcss.com'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"]
      }
    }
  }));
  app.use(cors({ origin: '*', allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With'], methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'] }));
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/assets', express.static(path.resolve(__dirname, 'public/assets')));
  app.use('/assets', express.static(path.resolve(__dirname, '../../public/assets')));
  app.get('/health', (req, res) => res.json({ status: 'ok' }));
  app.get('/licenses/info', async (req, res) => {
    try {
      res.json({ data: await licenses.findByKey(String(req.query.license_key || '').trim()) });
    } catch (error) {
      res.status(error.status || 404).json({ error: error.message });
    }
  });
  app.post('/licenses/info', async (req, res) => {
    try {
      res.json({ data: await licenses.findByKey(String(req.body.license_key || '').trim()) });
    } catch (error) {
      res.status(error.status || 404).json({ error: error.message });
    }
  });
  app.use('/api', apiRouter);
  app.use(webRouter);
  return app;
}
