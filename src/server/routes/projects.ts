import { Router } from 'express';
import type { BimDocument } from '../../shared/bimSchema';
import type { AppDatabase, SaveProjectRenderInput } from '../db';
import {
  type AuthedRequest,
  HttpTaskError,
  createRequireAuth,
  sendErrorResponse,
} from './common';

export function createProjectsRouter(appDb: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(appDb);

  router.get('/api/projects', requireAuth, (req: AuthedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      res.json({
        projects: appDb.listUserProjects(userId),
        storageUsedBytes: appDb.getUserStorageUsageBytes(userId),
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/projects', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = req.body as {
        name?: string;
        doc?: BimDocument;
        workspaceMeta?: Record<string, unknown>;
      };
      if (!body?.doc || !body.doc.base_structure) {
        throw new HttpTaskError(400, '缺少有效的 BIM 项目数据');
      }
      const created = appDb.createProject(req.authUser!.id, {
        name: body.name || body.doc.meta?.project_name || '未命名户型工程',
        doc: body.doc,
        workspaceMeta: body.workspaceMeta,
      });
      res.status(201).json(created);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.get('/api/projects/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const detail = appDb.getProjectWithRenders(req.authUser!.id, req.params.id);
      res.json(detail);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.put('/api/projects/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const body = req.body as {
        name?: string;
        doc?: BimDocument;
        workspaceMeta?: Record<string, unknown>;
      };
      const updated = appDb.updateProject(req.authUser!.id, req.params.id, {
        name: body?.name,
        doc: body?.doc,
        workspaceMeta: body?.workspaceMeta,
      });
      res.json({ project: updated });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.delete('/api/projects/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      appDb.deleteProject(userId, req.params.id);
      res.json({
        ok: true,
        storageUsedBytes: appDb.getUserStorageUsageBytes(userId),
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/projects/:id/renders', requireAuth, (req: AuthedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const body = req.body as SaveProjectRenderInput;
      if (!body?.imageDataUrl || !body?.slotId || !body?.proposalId) {
        throw new HttpTaskError(400, '效果图落盘参数不完整');
      }
      const render = appDb.saveProjectRender(userId, req.params.id, body);
      res.status(201).json({
        render,
        storageUsedBytes: appDb.getUserStorageUsageBytes(userId),
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.delete('/api/projects/:id/renders/:renderId', requireAuth, (req: AuthedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      appDb.deleteProjectRender(userId, req.params.id, req.params.renderId);
      res.json({
        ok: true,
        storageUsedBytes: appDb.getUserStorageUsageBytes(userId),
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.get('/api/projects/:id/renders/:renderId/file', requireAuth, (req: AuthedRequest, res) => {
    try {
      const kind = req.query.kind === 'clay' ? 'clay' : 'image';
      const { filePath, mimeType } = appDb.getRenderFilePath(
        req.authUser!.id,
        req.params.id,
        req.params.renderId,
        kind
      );
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.sendFile(filePath);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  return router;
}
