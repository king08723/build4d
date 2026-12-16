import type { NextFunction, Request, Response } from 'express';
import type { AuthUser, ModelSlotId } from '../../shared/modelConfig';
import { AppDatabase, StorageError, parseCookies } from '../db';
import { LlmError, formatLlmError } from '../llmRouter';

export const SESSION_COOKIE_NAME = 'build4d_session';
export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;

export class HttpTaskError extends Error {
  status: number;
  code?: string;
  slot?: ModelSlotId;
  details?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    extra?: { code?: string; slot?: ModelSlotId; details?: Record<string, unknown> }
  ) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.slot = extra?.slot;
    this.details = extra?.details;
  }
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
}

export function sendErrorResponse(res: Response, err: unknown) {
  if (err instanceof HttpTaskError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.slot ? { slot: err.slot } : {}),
      ...(err.details ? { details: err.details } : {}),
    });
    return;
  }
  if (err instanceof StorageError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
    });
    return;
  }
  if (err instanceof LlmError) {
    res.status(err.status).json({
      error: err.message,
      ...(err.code ? { code: err.code } : {}),
      ...(err.slot ? { slot: err.slot } : {}),
    });
    return;
  }
  const formatted = formatLlmError(err);
  res.status(formatted.status).json({
    error: formatted.message,
    ...(formatted.code ? { code: formatted.code } : {}),
    ...(formatted.slot ? { slot: formatted.slot } : {}),
  });
}

export function getAuthUserFromRequest(appDb: AppDatabase, req: Request): AuthUser | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const userId = appDb.verifySessionToken(token);
  if (!userId) return null;
  return appDb.findUserById(userId);
}

export function createRequireAuth(appDb: AppDatabase) {
  return function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const user = getAuthUserFromRequest(appDb, req);
    if (!user) {
      res.status(401).json({
        code: 'AUTH_REQUIRED',
        error: '请先登录或注册账号后再继续操作',
      });
      return;
    }
    req.authUser = user;
    next();
  };
}

export function setSessionCookie(appDb: AppDatabase, req: Request, res: Response, userId: string) {
  const token = appDb.signSessionToken(userId);
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function isInviteCodeRequired(): boolean {
  return Boolean(process.env.INVITE_CODE?.trim());
}
