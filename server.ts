import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { AppDatabase } from './src/server/db';
import { createAuthRouter } from './src/server/routes/auth';
import { createProjectsRouter } from './src/server/routes/projects';
import { createAiTasksRouter } from './src/server/routes/aiTasks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const appDb = new AppDatabase();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '32mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use(createAuthRouter(appDb));
app.use(createProjectsRouter(appDb));
app.use(createAiTasksRouter(appDb));

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(__dirname, 'dist');
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[图构 CAD] Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
