import { Router } from 'express';
import {
  type AdvancedModelSlotId,
  type AuthUser,
  type CoreModelSlotId,
  type ModelProtocol,
  type RenderEndpointMode,
  type TestModelConnectionPayload,
  type UpdateUserModelConfigPayload,
  defaultModelForSlot,
} from '../../shared/modelConfig';
import { type AppDatabase, verifyPassword } from '../db';
import { testModelConnection } from '../llmRouter';
import {
  type AuthedRequest,
  HttpTaskError,
  clearSessionCookie,
  createRequireAuth,
  getAuthUserFromRequest,
  isInviteCodeRequired,
  sendErrorResponse,
  setSessionCookie,
} from './common';

export function createAuthRouter(appDb: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(appDb);

  // ---- Auth Routes ----

  router.get('/api/auth/me', (req, res) => {
    const user = getAuthUserFromRequest(appDb, req);
    const storageUsedBytes = user ? appDb.getUserStorageUsageBytes(user.id) : 0;
    res.json({
      user,
      inviteRequired: isInviteCodeRequired(),
      storageUsedBytes,
      storageQuotaBytes: appDb.getStorageQuotaBytes(),
    });
  });

  router.post('/api/auth/register', (req, res) => {
    try {
      const body = req.body as {
        email?: string;
        password?: string;
        name?: string;
        inviteCode?: string;
      };
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      const inviteCode = typeof body?.inviteCode === 'string' ? body.inviteCode.trim() : '';

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new HttpTaskError(400, '请输入有效的电子邮箱地址');
      }
      if (password.length < 6 || password.length > 128) {
        throw new HttpTaskError(400, '密码长度需在 6 ~ 128 位之间');
      }

      const requiredInvite = process.env.INVITE_CODE?.trim();
      if (requiredInvite && inviteCode !== requiredInvite) {
        throw new HttpTaskError(403, '邀请码无效，请联系管理员获取正确邀请码');
      }

      const user = appDb.createUser(email, password, name);
      setSessionCookie(appDb, req, res, user.id);
      res.status(201).json({
        user,
        inviteRequired: isInviteCodeRequired(),
        storageUsedBytes: 0,
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/auth/login', (req, res) => {
    try {
      const body = req.body as { email?: string; password?: string };
      const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body?.password === 'string' ? body.password : '';

      if (!email || !password) {
        throw new HttpTaskError(400, '请输入邮箱与密码');
      }

      const record = appDb.findUserByEmail(email);
      if (!record || !verifyPassword(password, record.passwordHash)) {
        throw new HttpTaskError(401, '邮箱或密码错误');
      }

      const user: AuthUser = {
        id: record.id,
        email: record.email,
        name: record.name,
        createdAt: record.createdAt,
      };
      setSessionCookie(appDb, req, res, user.id);
      res.json({
        user,
        inviteRequired: isInviteCodeRequired(),
        storageUsedBytes: appDb.getUserStorageUsageBytes(user.id),
        storageQuotaBytes: appDb.getStorageQuotaBytes(),
      });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // ---- Model Settings Routes ----

  router.get('/api/settings/models', requireAuth, (req: AuthedRequest, res) => {
    try {
      const config = appDb.getPublicUserModelConfig(req.authUser!.id);
      res.json(config);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.put('/api/settings/models', requireAuth, (req: AuthedRequest, res) => {
    try {
      const payload = req.body as UpdateUserModelConfigPayload;
      if (!payload || typeof payload !== 'object' || !payload.shared || !payload.slots) {
        throw new HttpTaskError(400, '模型配置请求体结构无效');
      }
      const updated = appDb.saveUserModelConfig(req.authUser!.id, payload);
      res.json(updated);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/settings/models/test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const body = req.body as TestModelConnectionPayload;
      const slot = body?.slot;
      const validSlots = new Set(['vision', 'planning', 'render', 'purifier', 'floorplan_render', 'qa_vision', 'vision_fast']);
      if (!slot || !validSlots.has(slot)) {
        throw new HttpTaskError(400, '无效的模型槽位标识');
      }
      const protocol: ModelProtocol = body.protocol === 'openai' ? 'openai' : 'gemini';
      const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
      const model =
        typeof body.model === 'string' && body.model.trim()
          ? body.model.trim()
          : defaultModelForSlot(protocol, slot);
      const imageEndpointMode: RenderEndpointMode =
        body.imageEndpointMode === 'images_api' || body.imageEndpointMode === 'chat_completions'
          ? body.imageEndpointMode
          : 'auto';

      let apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!apiKey) {
        const dec = appDb.getDecryptedUserModelConfig(req.authUser!.id);
        const slotSaved =
          slot === 'vision' || slot === 'planning' || slot === 'render'
            ? dec.slots[slot as CoreModelSlotId]
            : dec.advancedSlots?.[slot as AdvancedModelSlotId];
        if (body.useSavedKey && slotSaved) {
          apiKey = slotSaved.apiKey || (protocol === dec.shared.protocol ? dec.shared.apiKey : '');
        } else if (body.useSavedSharedKey) {
          apiKey = dec.shared.apiKey;
        }
      }

      if (!apiKey) {
        res.json({
          ok: false,
          latencyMs: 0,
          message: '请先输入或保存有效 API Key 后再测试连通性',
        });
        return;
      }

      const result = await testModelConnection({
        slot,
        protocol,
        baseUrl,
        model,
        apiKey,
        imageEndpointMode,
      });
      res.json(result);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  return router;
}
