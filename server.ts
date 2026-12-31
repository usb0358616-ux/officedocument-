import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs';
import {getDb, DATA_DIR, DEVICE_NAME} from './server/db.ts';
import {apiRouter} from './server/routes.ts';
import {startBackupScheduler} from './server/backup.ts';
import {startWatchFolderScheduler} from './server/watchFolder.ts';

async function bootstrap() {
  // Initialize SQLite database & portable data folders
  getDb();
  startBackupScheduler();
  startWatchFolderScheduler();

  const app = express();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  app.set('trust proxy', true);
  app.use(express.json({limit: '25mb'}));
  app.use(express.urlencoded({extended: true, limit: '25mb'}));

  // Mount API routes
  app.use('/api', apiRouter);

  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const tlsCertPath = (process.env.TLS_CERT_PATH || '').trim();
  const tlsKeyPath = (process.env.TLS_KEY_PATH || '').trim();

  if (tlsCertPath && tlsKeyPath && fs.existsSync(tlsCertPath) && fs.existsSync(tlsKeyPath)) {
    const creds = {
      cert: fs.readFileSync(tlsCertPath),
      key: fs.readFileSync(tlsKeyPath),
    };
    https.createServer(creds, app).listen(port, '0.0.0.0', () => {
      console.log(`[نظام السجل الموحد] يعمل بوضع HTTPS محلي على المنفذ ${port} | الجهاز: ${DEVICE_NAME} | البيانات: ${DATA_DIR}`);
    });
  } else {
    http.createServer(app).listen(port, '0.0.0.0', () => {
      console.log(`[نظام السجل الموحد] يعمل (${isProd ? 'إنتاج' : 'تطوير'}) على المنفذ ${port} | الجهاز: ${DEVICE_NAME} | البيانات: ${DATA_DIR}`);
    });
  }
}

bootstrap().catch((err) => {
  console.error('فشل تشغيل الخادم:', err);
  process.exit(1);
});
