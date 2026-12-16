import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type { BimDocument, DesignPlanAsset } from '../shared/bimSchema';
import { normalizeBimDocument } from '../shared/bimNormalizer';
import {
  ADVANCED_SLOT_FALLBACK,
  type AdvancedModelSlotId,
  type AuthUser,
  type CoreModelSlotId,
  type ModelProtocol,
  type ModelSlotId,
  type ProjectSummary,
  type PublicAdvancedSlotConfig,
  type PublicUserModelConfig,
  type RenderEndpointMode,
  type UpdateAdvancedSlotConfigInput,
  type UpdateUserModelConfigPayload,
  defaultModelForSlot,
} from '../shared/modelConfig';
import type { ImageProviderCapabilities } from '../shared/providerCapabilities';
import type {
  GeneratedRenderItem,
  RenderAspectRatio,
  RenderResolution,
  RenderStyleId,
} from '../lib/renderPromptBuilder';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

export interface StoredSharedModelConfig {
  protocol: ModelProtocol;
  baseUrl: string;
  encryptedApiKey: string;
}

export interface StoredSlotModelConfig {
  useShared: boolean;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  encryptedApiKey: string;
  imageEndpointMode?: RenderEndpointMode;
  capabilityOverrides?: Partial<ImageProviderCapabilities>;
}

export interface StoredAdvancedSlotModelConfig extends StoredSlotModelConfig {
  enabled: boolean;
}

export interface StoredUserModelConfig {
  shared: StoredSharedModelConfig;
  slots: Record<CoreModelSlotId, StoredSlotModelConfig>;
  advancedSlots?: Record<AdvancedModelSlotId, StoredAdvancedSlotModelConfig>;
}

export interface DecryptedUserModelConfig {
  shared: {
    protocol: ModelProtocol;
    baseUrl: string;
    apiKey: string;
  };
  slots: Record<
    CoreModelSlotId,
    {
      useShared: boolean;
      protocol: ModelProtocol;
      baseUrl: string;
      model: string;
      apiKey: string;
      imageEndpointMode?: RenderEndpointMode;
      capabilityOverrides?: Partial<ImageProviderCapabilities>;
    }
  >;
  advancedSlots?: Record<
    AdvancedModelSlotId,
    {
      enabled: boolean;
      useShared: boolean;
      protocol: ModelProtocol;
      baseUrl: string;
      model: string;
      apiKey: string;
      imageEndpointMode?: RenderEndpointMode;
      capabilityOverrides?: Partial<ImageProviderCapabilities>;
    }
  >;
}

export interface PipelineMetricInput {
  jobKind: string;
  sourceType?: string | null;
  model?: string | null;
  purifierApplied?: boolean;
  wallRecall?: number | null;
  outlineDrift?: number | null;
  qaScore?: number | null;
  qaPassed?: boolean | null;
  retryCount?: number;
  degradationApplied?: string[];
  durationMs?: number;
}

export interface PipelineMetricRecord {
  id: string;
  jobKind: string;
  sourceType: string | null;
  model: string | null;
  purifierApplied: boolean;
  wallRecall: number | null;
  outlineDrift: number | null;
  qaScore: number | null;
  qaPassed: boolean | null;
  retryCount: number;
  degradationApplied: string[];
  durationMs: number;
  createdAt: number;
}

export interface SaveProjectDesignPlanInput {
  id?: string;
  planId: string;
  planName: string;
  directionFocus?: string;
  imageDataUrl: string;
  proposalId?: string | null;
  batchId?: string | null;
  createdAt?: number;
}

export interface SaveProjectRenderInput {
  id?: string;
  proposalId: string;
  proposalName?: string;
  slotId: string;
  slotLabel: string;
  roomId: string;
  roomLabel: string;
  styleId: string;
  styleLabel: string;
  lightingLabel: string;
  aspectRatio: RenderAspectRatio;
  resolution?: RenderResolution;
  isStyleAnchor?: boolean;
  usedStyleAnchor?: boolean;
  usedHiddenWall?: boolean;
  promptText?: string;
  modelNotes?: string;
  parentRenderId?: string;
  editInstruction?: string;
  isInpaintEdit?: boolean;
  imageDataUrl: string;
  clayDataUrl?: string | null;
  createdAt?: number;
}

export interface ProjectDetailRecord {
  project: ProjectSummary & {
    doc: BimDocument;
    workspaceMeta: Record<string, unknown>;
  };
  renders: GeneratedRenderItem[];
  designPlans: DesignPlanAsset[];
}

export class StorageError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(password, salt, 64);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function decodeImageDataPayload(
  rawDataUrl: string,
  defaultMime: string
): { buffer: Buffer; mimeType: string; ext: string } {
  const trimmed = rawDataUrl.trim();
  let mimeType = defaultMime;
  let base64Body = trimmed;

  const match = /^data:([^;,]+);base64,(.*)$/i.exec(trimmed);
  if (match) {
    mimeType = match[1].trim().toLowerCase();
    base64Body = match[2].trim();
  }

  if (!base64Body) {
    throw new StorageError(400, '图像数据为空');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    throw new StorageError(400, '图像 Base64 解码为空');
  }

  // Magic-byte fallback when upstream CDN/OSS serves application/octet-stream
  if (mimeType === 'application/octet-stream' || mimeType === 'binary/octet-stream') {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      mimeType = 'image/png';
    } else if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      mimeType = 'image/jpeg';
    } else if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46) {
      mimeType = 'image/webp';
    }
  }

  const extMap: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
  };
  const ext = extMap[mimeType];
  if (!ext) {
    throw new StorageError(400, `不支持的图片 MIME 类型：${mimeType}`);
  }
  return { buffer, mimeType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType, ext };
}

function normalizeProtocol(val: unknown): ModelProtocol {
  return val === 'openai' ? 'openai' : 'gemini';
}

function normalizeEndpointMode(val: unknown): RenderEndpointMode {
  if (val === 'images_api' || val === 'chat_completions') return val;
  return 'auto';
}

function normalizeBaseUrl(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function normalizeCapabilityOverrides(
  raw: unknown
): Partial<ImageProviderCapabilities> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<ImageProviderCapabilities> = {};
  if (obj.maxResolution === '1K' || obj.maxResolution === '2K' || obj.maxResolution === '4K') {
    out.maxResolution = obj.maxResolution;
  }
  if (typeof obj.maxReferenceImages === 'number' && Number.isFinite(obj.maxReferenceImages)) {
    out.maxReferenceImages = Math.max(1, Math.min(8, Math.round(obj.maxReferenceImages)));
  }
  for (const flag of [
    'supportsMultiRef',
    'supportsInpaintMask',
    'supportsStyleMoodboard',
    'supportsLayerDecompose',
    'supportsNegativePrompt',
    'supportsAspectRatioParam',
  ] as const) {
    if (typeof obj[flag] === 'boolean') {
      out[flag] = obj[flag] as boolean;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildDefaultStoredConfig(): StoredUserModelConfig {
  const mkAdv = (slot: AdvancedModelSlotId): StoredAdvancedSlotModelConfig => ({
    enabled: false,
    useShared: true,
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: defaultModelForSlot('gemini', ADVANCED_SLOT_FALLBACK[slot]),
    encryptedApiKey: '',
    ...(ADVANCED_SLOT_FALLBACK[slot] === 'render' ? { imageEndpointMode: 'auto' as RenderEndpointMode } : {}),
  });
  return {
    shared: {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      encryptedApiKey: '',
    },
    slots: {
      vision: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-pro',
        encryptedApiKey: '',
      },
      planning: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-pro',
        encryptedApiKey: '',
      },
      render: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash-image',
        encryptedApiKey: '',
        imageEndpointMode: 'auto',
      },
    },
    advancedSlots: {
      purifier: mkAdv('purifier'),
      floorplan_render: mkAdv('floorplan_render'),
      qa_vision: mkAdv('qa_vision'),
      vision_fast: mkAdv('vision_fast'),
    },
  };
}

function loadOrCreateSecrets(dataDir: string): { encryptionKey: Buffer; sessionSecret: string } {
  const envEnc = process.env.APP_ENCRYPTION_KEY?.trim();
  const envSes = process.env.SESSION_SECRET?.trim();
  if (envEnc && envSes) {
    return {
      encryptionKey: crypto.createHash('sha256').update(envEnc).digest(),
      sessionSecret: envSes,
    };
  }

  const secretFile = path.join(dataDir, '.app_secrets.json');
  let persisted: { encryptionKeyHex?: string; sessionSecretHex?: string } = {};
  if (fs.existsSync(secretFile)) {
    try {
      persisted = JSON.parse(fs.readFileSync(secretFile, 'utf8')) as typeof persisted;
    } catch {
      persisted = {};
    }
  }

  let dirty = false;
  if (!persisted.encryptionKeyHex) {
    persisted.encryptionKeyHex = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }
  if (!persisted.sessionSecretHex) {
    persisted.sessionSecretHex = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }
  if (dirty) {
    fs.writeFileSync(secretFile, JSON.stringify(persisted, null, 2), { mode: 0o600 });
  }

  const rawEnc = envEnc || persisted.encryptionKeyHex;
  const rawSes = envSes || persisted.sessionSecretHex;
  return {
    encryptionKey: crypto.createHash('sha256').update(rawEnc).digest(),
    sessionSecret: rawSes,
  };
}

export class AppDatabase {
  readonly dataDir: string;
  readonly rendersDir: string;
  readonly designPlansDir: string;
  readonly db: DatabaseSync;
  private readonly encryptionKey: Buffer;
  private readonly sessionSecret: string;

  constructor(customDataDir?: string) {
    this.dataDir = path.resolve(
      customDataDir || process.env.DATA_DIR || path.join(process.cwd(), 'data')
    );
    this.rendersDir = path.join(this.dataDir, 'renders');
    this.designPlansDir = path.join(this.dataDir, 'design_plans');
    fs.mkdirSync(this.rendersDir, { recursive: true });
    fs.mkdirSync(this.designPlansDir, { recursive: true });

    const secrets = loadOrCreateSecrets(this.dataDir);
    this.encryptionKey = secrets.encryptionKey;
    this.sessionSecret = secrets.sessionSecret;

    const dbPath = path.join(this.dataDir, 'build4d.db');
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_model_configs (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        doc_json TEXT NOT NULL,
        workspace_meta_json TEXT NOT NULL,
        usable_area_m2 REAL NOT NULL DEFAULT 0,
        wall_count INTEGER NOT NULL DEFAULT 0,
        proposal_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_projects_user_updated
        ON projects(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS project_renders (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        proposal_id TEXT NOT NULL,
        slot_id TEXT NOT NULL,
        slot_label TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_label TEXT NOT NULL,
        style_id TEXT NOT NULL,
        style_label TEXT NOT NULL,
        lighting_label TEXT NOT NULL,
        aspect_ratio TEXT NOT NULL,
        image_size TEXT NOT NULL,
        prompt_text TEXT NOT NULL,
        extra_meta_json TEXT NOT NULL DEFAULT '{}',
        model_notes TEXT,
        parent_render_id TEXT,
        edit_instruction TEXT,
        is_inpaint_edit INTEGER NOT NULL DEFAULT 0,
        image_path TEXT NOT NULL,
        image_mime TEXT NOT NULL,
        image_bytes INTEGER NOT NULL,
        clay_path TEXT,
        clay_mime TEXT,
        clay_bytes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_renders_project_created
        ON project_renders(project_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_renders_user
        ON project_renders(user_id);

      CREATE TABLE IF NOT EXISTS project_design_plans (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id TEXT NOT NULL,
        plan_name TEXT NOT NULL,
        direction_focus TEXT NOT NULL DEFAULT '',
        proposal_id TEXT,
        batch_id TEXT,
        image_path TEXT NOT NULL,
        image_mime TEXT NOT NULL,
        image_bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_design_plans_project_created
        ON project_design_plans(project_id, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_design_plans_user
        ON project_design_plans(user_id);

      CREATE TABLE IF NOT EXISTS ai_pipeline_metrics (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        job_kind TEXT NOT NULL,
        source_type TEXT,
        model TEXT,
        purifier_applied INTEGER NOT NULL DEFAULT 0,
        wall_recall REAL,
        outline_drift REAL,
        qa_score REAL,
        qa_passed INTEGER,
        retry_count INTEGER NOT NULL DEFAULT 0,
        degradation_json TEXT NOT NULL DEFAULT '[]',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_metrics_user_created
        ON ai_pipeline_metrics(user_id, created_at DESC);
    `);

    this.deduplicateProjectRendersBySlot();
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_renders_project_slot
        ON project_renders(project_id, slot_id);
    `);
  }

  private deduplicateProjectRendersBySlot() {
    const staleRows = this.db
      .prepare(
        `SELECT id, image_path, clay_path
         FROM project_renders
         WHERE id NOT IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (PARTITION BY project_id, slot_id ORDER BY created_at DESC, rowid DESC) AS rn
             FROM project_renders
           )
           WHERE rn = 1
         )`
      )
      .all() as Array<{ id: string; image_path: string; clay_path: string | null }>;

    if (staleRows.length === 0) return;

    const delStmt = this.db.prepare('DELETE FROM project_renders WHERE id = ?');
    for (const row of staleRows) {
      delStmt.run(row.id);
      for (const rel of [row.image_path, row.clay_path]) {
        if (!rel) continue;
        const abs = path.resolve(this.rendersDir, rel);
        if (abs.startsWith(this.rendersDir + path.sep)) {
          fs.rmSync(abs, { force: true });
        }
      }
    }
  }

  close() {
    this.db.close();
  }

  encryptSecret(plaintext: string): string {
    const trimmed = plaintext.trim();
    if (!trimmed) return '';
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decryptSecret(payload: string): string {
    if (!payload) return '';
    const parts = payload.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new StorageError(500, '模型密钥密文格式损坏，请重新保存 API Key');
    }
    try {
      const iv = Buffer.from(parts[1], 'base64');
      const tag = Buffer.from(parts[2], 'base64');
      const data = Buffer.from(parts[3], 'base64');
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.encryptionKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      throw new StorageError(500, '模型密钥解密失败（可能加密密钥已变更），请在「模型设置」重新填写 API Key');
    }
  }

  signSessionToken(userId: string): string {
    const payloadObj = { uid: userId, exp: Date.now() + SESSION_TTL_MS };
    const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifySessionToken(token: string): string | null {
    if (!token) return null;
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return null;
    const encoded = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', this.sessionSecret)
      .update(encoded)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
        uid?: string;
        exp?: number;
      };
      if (!parsed.uid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
        return null;
      }
      return parsed.uid;
    } catch {
      return null;
    }
  }

  // ---- Users ----

  createUser(emailRaw: string, password: string, nameRaw?: string): AuthUser {
    const email = emailRaw.trim().toLowerCase();
    const existing = this.findUserByEmail(email);
    if (existing) {
      throw new StorageError(409, '该邮箱已注册，请直接登录');
    }
    const now = Date.now();
    const id = crypto.randomUUID();
    const name = (nameRaw || '').trim() || email.split('@')[0] || '设计师';
    const passwordHash = hashPassword(password);

    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, email, name, passwordHash, now, now);

    return { id, email, name, createdAt: now };
  }

  findUserByEmail(emailRaw: string): (AuthUser & { passwordHash: string }) | null {
    const email = emailRaw.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT id, email, name, password_hash, created_at FROM users WHERE email = ?')
      .get(email) as
      | { id: string; email: string; name: string; password_hash: string; created_at: number }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      createdAt: row.created_at,
    };
  }

  findUserById(userId: string): AuthUser | null {
    const row = this.db
      .prepare('SELECT id, email, name, created_at FROM users WHERE id = ?')
      .get(userId) as { id: string; email: string; name: string; created_at: number } | undefined;
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      createdAt: row.created_at,
    };
  }

  // ---- Model Config ----

  getStoredUserModelConfig(userId: string): StoredUserModelConfig {
    const row = this.db
      .prepare('SELECT config_json FROM user_model_configs WHERE user_id = ?')
      .get(userId) as { config_json: string } | undefined;
    const defaults = buildDefaultStoredConfig();
    if (!row) return defaults;

    try {
      const parsed = JSON.parse(row.config_json) as Partial<StoredUserModelConfig>;
      const sharedProtocol = normalizeProtocol(parsed.shared?.protocol);
      const mergeSlot = (slot: CoreModelSlotId): StoredSlotModelConfig => {
        const raw = parsed.slots?.[slot];
        const proto = normalizeProtocol(raw?.protocol ?? sharedProtocol);
        const capOverrides = normalizeCapabilityOverrides(raw?.capabilityOverrides);
        return {
          useShared: raw?.useShared !== false,
          protocol: proto,
          baseUrl: normalizeBaseUrl(raw?.baseUrl),
          model: typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : defaultModelForSlot(proto, slot),
          encryptedApiKey: typeof raw?.encryptedApiKey === 'string' ? raw.encryptedApiKey : '',
          ...(slot === 'render'
            ? { imageEndpointMode: normalizeEndpointMode(raw?.imageEndpointMode) }
            : {}),
          ...(capOverrides ? { capabilityOverrides: capOverrides } : {}),
        };
      };

      const mergeAdvSlot = (slot: AdvancedModelSlotId): StoredAdvancedSlotModelConfig => {
        const raw = parsed.advancedSlots?.[slot];
        const fallback = ADVANCED_SLOT_FALLBACK[slot];
        const proto = normalizeProtocol(raw?.protocol ?? sharedProtocol);
        const capOverrides = normalizeCapabilityOverrides(raw?.capabilityOverrides);
        return {
          enabled: Boolean(raw?.enabled),
          useShared: raw?.useShared !== false,
          protocol: proto,
          baseUrl: normalizeBaseUrl(raw?.baseUrl),
          model: typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : defaultModelForSlot(proto, fallback),
          encryptedApiKey: typeof raw?.encryptedApiKey === 'string' ? raw.encryptedApiKey : '',
          ...(fallback === 'render'
            ? { imageEndpointMode: normalizeEndpointMode(raw?.imageEndpointMode) }
            : {}),
          ...(capOverrides ? { capabilityOverrides: capOverrides } : {}),
        };
      };

      return {
        shared: {
          protocol: sharedProtocol,
          baseUrl: normalizeBaseUrl(parsed.shared?.baseUrl ?? defaults.shared.baseUrl),
          encryptedApiKey:
            typeof parsed.shared?.encryptedApiKey === 'string' ? parsed.shared.encryptedApiKey : '',
        },
        slots: {
          vision: mergeSlot('vision'),
          planning: mergeSlot('planning'),
          render: mergeSlot('render'),
        },
        advancedSlots: {
          purifier: mergeAdvSlot('purifier'),
          floorplan_render: mergeAdvSlot('floorplan_render'),
          qa_vision: mergeAdvSlot('qa_vision'),
          vision_fast: mergeAdvSlot('vision_fast'),
        },
      };
    } catch {
      return defaults;
    }
  }

  getDecryptedUserModelConfig(userId: string): DecryptedUserModelConfig {
    const stored = this.getStoredUserModelConfig(userId);
    const safeDecrypt = (enc: string) => {
      if (!enc) return '';
      try {
        return this.decryptSecret(enc);
      } catch {
        return '';
      }
    };

    const decAdv = (slot: AdvancedModelSlotId) => {
      const s = stored.advancedSlots?.[slot] || buildDefaultStoredConfig().advancedSlots![slot];
      return {
        enabled: Boolean(s.enabled),
        useShared: s.useShared,
        protocol: s.protocol,
        baseUrl: s.baseUrl,
        model: s.model,
        apiKey: safeDecrypt(s.encryptedApiKey),
        ...(ADVANCED_SLOT_FALLBACK[slot] === 'render'
          ? { imageEndpointMode: s.imageEndpointMode || ('auto' as RenderEndpointMode) }
          : {}),
        ...(s.capabilityOverrides ? { capabilityOverrides: s.capabilityOverrides } : {}),
      };
    };

    return {
      shared: {
        protocol: stored.shared.protocol,
        baseUrl: stored.shared.baseUrl,
        apiKey: safeDecrypt(stored.shared.encryptedApiKey),
      },
      slots: {
        vision: {
          useShared: stored.slots.vision.useShared,
          protocol: stored.slots.vision.protocol,
          baseUrl: stored.slots.vision.baseUrl,
          model: stored.slots.vision.model,
          apiKey: safeDecrypt(stored.slots.vision.encryptedApiKey),
        },
        planning: {
          useShared: stored.slots.planning.useShared,
          protocol: stored.slots.planning.protocol,
          baseUrl: stored.slots.planning.baseUrl,
          model: stored.slots.planning.model,
          apiKey: safeDecrypt(stored.slots.planning.encryptedApiKey),
        },
        render: {
          useShared: stored.slots.render.useShared,
          protocol: stored.slots.render.protocol,
          baseUrl: stored.slots.render.baseUrl,
          model: stored.slots.render.model,
          apiKey: safeDecrypt(stored.slots.render.encryptedApiKey),
          imageEndpointMode: stored.slots.render.imageEndpointMode || 'auto',
          ...(stored.slots.render.capabilityOverrides
            ? { capabilityOverrides: stored.slots.render.capabilityOverrides }
            : {}),
        },
      },
      advancedSlots: {
        purifier: decAdv('purifier'),
        floorplan_render: decAdv('floorplan_render'),
        qa_vision: decAdv('qa_vision'),
        vision_fast: decAdv('vision_fast'),
      },
    };
  }

  getPublicUserModelConfig(userId: string): PublicUserModelConfig {
    const dec = this.getDecryptedUserModelConfig(userId);
    const hasSharedKey = Boolean(dec.shared.apiKey);
    const hasAnyConfiguredKey =
      hasSharedKey ||
      Boolean(dec.slots.vision.apiKey) ||
      Boolean(dec.slots.planning.apiKey) ||
      Boolean(dec.slots.render.apiKey) ||
      Boolean(dec.advancedSlots?.purifier.apiKey) ||
      Boolean(dec.advancedSlots?.floorplan_render.apiKey) ||
      Boolean(dec.advancedSlots?.qa_vision.apiKey) ||
      Boolean(dec.advancedSlots?.vision_fast.apiKey);

    const toPublicAdv = (slot: AdvancedModelSlotId): PublicAdvancedSlotConfig => {
      const s = dec.advancedSlots![slot];
      return {
        enabled: s.enabled,
        useShared: s.useShared,
        protocol: s.protocol,
        baseUrl: s.baseUrl,
        model: s.model,
        hasApiKey: Boolean(s.apiKey),
        apiKeyHint: maskApiKey(s.apiKey),
        ...(ADVANCED_SLOT_FALLBACK[slot] === 'render'
          ? { imageEndpointMode: s.imageEndpointMode || ('auto' as RenderEndpointMode) }
          : {}),
        ...(s.capabilityOverrides ? { capabilityOverrides: s.capabilityOverrides } : {}),
      };
    };

    return {
      shared: {
        protocol: dec.shared.protocol,
        baseUrl: dec.shared.baseUrl,
        hasApiKey: hasSharedKey,
        apiKeyHint: maskApiKey(dec.shared.apiKey),
      },
      slots: {
        vision: {
          useShared: dec.slots.vision.useShared,
          protocol: dec.slots.vision.protocol,
          baseUrl: dec.slots.vision.baseUrl,
          model: dec.slots.vision.model,
          hasApiKey: Boolean(dec.slots.vision.apiKey),
          apiKeyHint: maskApiKey(dec.slots.vision.apiKey),
        },
        planning: {
          useShared: dec.slots.planning.useShared,
          protocol: dec.slots.planning.protocol,
          baseUrl: dec.slots.planning.baseUrl,
          model: dec.slots.planning.model,
          hasApiKey: Boolean(dec.slots.planning.apiKey),
          apiKeyHint: maskApiKey(dec.slots.planning.apiKey),
        },
        render: {
          useShared: dec.slots.render.useShared,
          protocol: dec.slots.render.protocol,
          baseUrl: dec.slots.render.baseUrl,
          model: dec.slots.render.model,
          hasApiKey: Boolean(dec.slots.render.apiKey),
          apiKeyHint: maskApiKey(dec.slots.render.apiKey),
          imageEndpointMode: dec.slots.render.imageEndpointMode || 'auto',
          ...(dec.slots.render.capabilityOverrides
            ? { capabilityOverrides: dec.slots.render.capabilityOverrides }
            : {}),
        },
      },
      advancedSlots: {
        purifier: toPublicAdv('purifier'),
        floorplan_render: toPublicAdv('floorplan_render'),
        qa_vision: toPublicAdv('qa_vision'),
        vision_fast: toPublicAdv('vision_fast'),
      },
      hasAnyConfiguredKey,
    };
  }

  saveUserModelConfig(
    userId: string,
    payload: UpdateUserModelConfigPayload
  ): PublicUserModelConfig {
    const prev = this.getStoredUserModelConfig(userId);
    const resolveEncryptedKey = (
      existingEncrypted: string,
      newPlain?: string,
      clear?: boolean
    ): string => {
      if (clear) return '';
      if (typeof newPlain === 'string' && newPlain.trim()) {
        return this.encryptSecret(newPlain.trim());
      }
      return existingEncrypted;
    };

    const nextSharedProtocol = normalizeProtocol(payload.shared?.protocol);
    const prevAdv = prev.advancedSlots || buildDefaultStoredConfig().advancedSlots!;
    const nextConfig: StoredUserModelConfig = {
      shared: {
        protocol: nextSharedProtocol,
        baseUrl: normalizeBaseUrl(payload.shared?.baseUrl),
        encryptedApiKey: resolveEncryptedKey(
          prev.shared.encryptedApiKey,
          payload.shared?.apiKey,
          payload.shared?.clearApiKey
        ),
      },
      slots: {
        vision: this.mergeUpdatedSlot('vision', prev.slots.vision, payload.slots?.vision, nextSharedProtocol, resolveEncryptedKey),
        planning: this.mergeUpdatedSlot('planning', prev.slots.planning, payload.slots?.planning, nextSharedProtocol, resolveEncryptedKey),
        render: this.mergeUpdatedSlot('render', prev.slots.render, payload.slots?.render, nextSharedProtocol, resolveEncryptedKey),
      },
      advancedSlots: {
        purifier: this.mergeUpdatedAdvancedSlot('purifier', prevAdv.purifier, payload.advancedSlots?.purifier, nextSharedProtocol, resolveEncryptedKey),
        floorplan_render: this.mergeUpdatedAdvancedSlot('floorplan_render', prevAdv.floorplan_render, payload.advancedSlots?.floorplan_render, nextSharedProtocol, resolveEncryptedKey),
        qa_vision: this.mergeUpdatedAdvancedSlot('qa_vision', prevAdv.qa_vision, payload.advancedSlots?.qa_vision, nextSharedProtocol, resolveEncryptedKey),
        vision_fast: this.mergeUpdatedAdvancedSlot('vision_fast', prevAdv.vision_fast, payload.advancedSlots?.vision_fast, nextSharedProtocol, resolveEncryptedKey),
      },
    };

    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO user_model_configs (user_id, config_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           config_json = excluded.config_json,
           updated_at = excluded.updated_at`
      )
      .run(userId, JSON.stringify(nextConfig), now);

    return this.getPublicUserModelConfig(userId);
  }

  private mergeUpdatedSlot(
    slot: CoreModelSlotId,
    prevSlot: StoredSlotModelConfig,
    input: UpdateUserModelConfigPayload['slots'][CoreModelSlotId] | undefined,
    sharedProtocol: ModelProtocol,
    resolveKey: (existing: string, newPlain?: string, clear?: boolean) => string
  ): StoredSlotModelConfig {
    if (!input) return prevSlot;
    const useShared = input.useShared !== false;
    const protocol = useShared ? sharedProtocol : normalizeProtocol(input.protocol);
    const modelTrimmed = typeof input.model === 'string' ? input.model.trim() : '';
    const capOverrides =
      input.capabilityOverrides === undefined
        ? prevSlot.capabilityOverrides
        : normalizeCapabilityOverrides(input.capabilityOverrides);
    return {
      useShared,
      protocol,
      baseUrl: normalizeBaseUrl(input.baseUrl),
      model: modelTrimmed || defaultModelForSlot(protocol, slot),
      encryptedApiKey: resolveKey(prevSlot.encryptedApiKey, input.apiKey, input.clearApiKey),
      ...(slot === 'render'
        ? { imageEndpointMode: normalizeEndpointMode(input.imageEndpointMode) }
        : {}),
      ...(capOverrides ? { capabilityOverrides: capOverrides } : {}),
    };
  }

  private mergeUpdatedAdvancedSlot(
    slot: AdvancedModelSlotId,
    prevSlot: StoredAdvancedSlotModelConfig,
    input: UpdateAdvancedSlotConfigInput | undefined,
    sharedProtocol: ModelProtocol,
    resolveKey: (existing: string, newPlain?: string, clear?: boolean) => string
  ): StoredAdvancedSlotModelConfig {
    if (!input) return prevSlot;
    const fallback = ADVANCED_SLOT_FALLBACK[slot];
    const useShared = input.useShared !== false;
    const protocol = useShared ? sharedProtocol : normalizeProtocol(input.protocol);
    const modelTrimmed = typeof input.model === 'string' ? input.model.trim() : '';
    const capOverrides =
      input.capabilityOverrides === undefined
        ? prevSlot.capabilityOverrides
        : normalizeCapabilityOverrides(input.capabilityOverrides);
    return {
      enabled: Boolean(input.enabled),
      useShared,
      protocol,
      baseUrl: normalizeBaseUrl(input.baseUrl),
      model: modelTrimmed || defaultModelForSlot(protocol, fallback),
      encryptedApiKey: resolveKey(prevSlot.encryptedApiKey, input.apiKey, input.clearApiKey),
      ...(fallback === 'render'
        ? { imageEndpointMode: normalizeEndpointMode(input.imageEndpointMode) }
        : {}),
      ...(capOverrides ? { capabilityOverrides: capOverrides } : {}),
    };
  }

  // ---- AI Pipeline Observability Metrics ----

  recordPipelineMetric(userId: string, input: PipelineMetricInput): string {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO ai_pipeline_metrics (
           id, user_id, job_kind, source_type, model, purifier_applied,
           wall_recall, outline_drift, qa_score, qa_passed, retry_count,
           degradation_json, duration_ms, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        input.jobKind,
        input.sourceType ?? null,
        input.model ?? null,
        input.purifierApplied ? 1 : 0,
        typeof input.wallRecall === 'number' ? input.wallRecall : null,
        typeof input.outlineDrift === 'number' ? input.outlineDrift : null,
        typeof input.qaScore === 'number' ? input.qaScore : null,
        typeof input.qaPassed === 'boolean' ? (input.qaPassed ? 1 : 0) : null,
        Math.max(0, Math.round(input.retryCount ?? 0)),
        JSON.stringify(input.degradationApplied || []),
        Math.max(0, Math.round(input.durationMs ?? 0)),
        now
      );
    return id;
  }

  listPipelineMetrics(userId: string, limit = 50): PipelineMetricRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, job_kind, source_type, model, purifier_applied,
                wall_recall, outline_drift, qa_score, qa_passed, retry_count,
                degradation_json, duration_ms, created_at
         FROM ai_pipeline_metrics
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(userId, safeLimit) as Array<{
      id: string;
      job_kind: string;
      source_type: string | null;
      model: string | null;
      purifier_applied: number;
      wall_recall: number | null;
      outline_drift: number | null;
      qa_score: number | null;
      qa_passed: number | null;
      retry_count: number;
      degradation_json: string;
      duration_ms: number;
      created_at: number;
    }>;

    return rows.map((r) => {
      let deg: string[] = [];
      try {
        const parsed = JSON.parse(r.degradation_json || '[]');
        if (Array.isArray(parsed)) deg = parsed.map(String);
      } catch {
        deg = [];
      }
      return {
        id: r.id,
        jobKind: r.job_kind,
        sourceType: r.source_type,
        model: r.model,
        purifierApplied: Boolean(r.purifier_applied),
        wallRecall: r.wall_recall,
        outlineDrift: r.outline_drift,
        qaScore: r.qa_score,
        qaPassed: r.qa_passed === null ? null : Boolean(r.qa_passed),
        retryCount: r.retry_count,
        degradationApplied: deg,
        durationMs: r.duration_ms,
        createdAt: r.created_at,
      };
    });
  }

  // ---- Projects ----

  listUserProjects(userId: string): ProjectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT
           p.id,
           p.name,
           p.usable_area_m2,
           p.wall_count,
           p.proposal_count,
           p.created_at,
           p.updated_at,
           (SELECT COUNT(*) FROM project_renders r WHERE r.project_id = p.id) AS render_count
         FROM projects p
         WHERE p.user_id = ?
         ORDER BY p.updated_at DESC`
      )
      .all(userId) as Array<{
      id: string;
      name: string;
      usable_area_m2: number;
      wall_count: number;
      proposal_count: number;
      created_at: number;
      updated_at: number;
      render_count: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      usableAreaM2: r.usable_area_m2,
      wallCount: r.wall_count,
      proposalCount: r.proposal_count,
      renderCount: r.render_count,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  createProject(
    userId: string,
    input: {
      name: string;
      doc: BimDocument;
      workspaceMeta?: Record<string, unknown>;
    }
  ): ProjectDetailRecord {
    const now = Date.now();
    const id = crypto.randomUUID();
    const name = (input.name || input.doc?.meta?.project_name || '未命名户型工程').trim().slice(0, 80);
    const docToSave: BimDocument = {
      ...input.doc,
      meta: { ...input.doc.meta, project_name: name },
    };
    const usableArea = Number(docToSave.meta?.usable_area_m2) || 0;
    const wallCount = docToSave.base_structure?.walls?.length || 0;
    const proposalCount = docToSave.design_proposals?.length || 0;

    this.db
      .prepare(
        `INSERT INTO projects (
           id, user_id, name, doc_json, workspace_meta_json,
           usable_area_m2, wall_count, proposal_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        name,
        JSON.stringify(docToSave),
        JSON.stringify(input.workspaceMeta || {}),
        usableArea,
        wallCount,
        proposalCount,
        now,
        now
      );

    return {
      project: {
        id,
        name,
        usableAreaM2: usableArea,
        wallCount,
        proposalCount,
        renderCount: 0,
        createdAt: now,
        updatedAt: now,
        doc: docToSave,
        workspaceMeta: input.workspaceMeta || {},
      },
      renders: [],
      designPlans: [],
    };
  }

  getProjectWithRenders(userId: string, projectId: string): ProjectDetailRecord {
    const row = this.db
      .prepare(
        `SELECT id, name, doc_json, workspace_meta_json, usable_area_m2, wall_count, proposal_count, created_at, updated_at
         FROM projects
         WHERE id = ? AND user_id = ?`
      )
      .get(projectId, userId) as
      | {
          id: string;
          name: string;
          doc_json: string;
          workspace_meta_json: string;
          usable_area_m2: number;
          wall_count: number;
          proposal_count: number;
          created_at: number;
          updated_at: number;
        }
      | undefined;

    if (!row) {
      throw new StorageError(404, '项目不存在或无访问权限');
    }

    const renderRows = this.db
      .prepare(
        `SELECT
           id, proposal_id, slot_id, slot_label, room_id, room_label,
           style_id, style_label, lighting_label, aspect_ratio, image_size,
           extra_meta_json, model_notes, parent_render_id, edit_instruction,
           is_inpaint_edit, clay_path, created_at
         FROM project_renders
         WHERE project_id = ? AND user_id = ?
         ORDER BY created_at DESC`
      )
      .all(projectId, userId) as Array<{
      id: string;
      proposal_id: string;
      slot_id: string;
      slot_label: string;
      room_id: string;
      room_label: string;
      style_id: string;
      style_label: string;
      lighting_label: string;
      aspect_ratio: string;
      image_size: string;
      extra_meta_json: string;
      model_notes: string | null;
      parent_render_id: string | null;
      edit_instruction: string | null;
      is_inpaint_edit: number;
      clay_path: string | null;
      created_at: number;
    }>;

    const renders: GeneratedRenderItem[] = renderRows.map((r) => {
      let extra: {
        proposalName?: string;
        isStyleAnchor?: boolean;
        usedStyleAnchor?: boolean;
        usedHiddenWall?: boolean;
      } = {};
      try {
        extra = JSON.parse(r.extra_meta_json || '{}') as typeof extra;
      } catch {
        extra = {};
      }
      return {
        id: r.id,
        proposalId: r.proposal_id,
        proposalName: extra.proposalName || '定案方案',
        slotId: r.slot_id as GeneratedRenderItem['slotId'],
        slotLabel: r.slot_label,
        roomId: r.room_id,
        roomLabel: r.room_label,
        styleId: r.style_id as RenderStyleId,
        styleLabel: r.style_label,
        lightingLabel: r.lighting_label,
        aspectRatio: r.aspect_ratio as RenderAspectRatio,
        resolution: (r.image_size || '2K') as RenderResolution,
        imageDataUrl: `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(r.id)}/file?kind=image`,
        clayDataUrl: r.clay_path
          ? `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(r.id)}/file?kind=clay`
          : null,
        isStyleAnchor: Boolean(extra.isStyleAnchor),
        usedStyleAnchor: Boolean(extra.usedStyleAnchor),
        usedHiddenWall: Boolean(extra.usedHiddenWall),
        createdAt: r.created_at,
        ...(r.model_notes ? { modelNotes: r.model_notes } : {}),
        ...(r.parent_render_id ? { parentRenderId: r.parent_render_id } : {}),
        ...(r.edit_instruction ? { editInstruction: r.edit_instruction } : {}),
        ...(r.is_inpaint_edit ? { isInpaintEdit: true } : {}),
      };
    });

    const designPlans = this.listProjectDesignPlans(userId, projectId);

    return {
      project: {
        id: row.id,
        name: row.name,
        usableAreaM2: row.usable_area_m2,
        wallCount: row.wall_count,
        proposalCount: row.proposal_count,
        renderCount: renders.length,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        doc: normalizeBimDocument(JSON.parse(row.doc_json) as BimDocument),
        workspaceMeta: JSON.parse(row.workspace_meta_json || '{}') as Record<string, unknown>,
      },
      renders,
      designPlans,
    };
  }

  updateProject(
    userId: string,
    projectId: string,
    patch: {
      name?: string;
      doc?: BimDocument;
      workspaceMeta?: Record<string, unknown>;
    }
  ): ProjectSummary {
    const existing = this.db
      .prepare(
        `SELECT id, name, doc_json, workspace_meta_json, usable_area_m2, wall_count, proposal_count, created_at
         FROM projects WHERE id = ? AND user_id = ?`
      )
      .get(projectId, userId) as
      | {
          id: string;
          name: string;
          doc_json: string;
          workspace_meta_json: string;
          usable_area_m2: number;
          wall_count: number;
          proposal_count: number;
          created_at: number;
        }
      | undefined;

    if (!existing) {
      throw new StorageError(404, '项目不存在或无访问权限');
    }

    const now = Date.now();
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) || existing.name : existing.name;
    let nextDocJson = existing.doc_json;
    let usableArea = existing.usable_area_m2;
    let wallCount = existing.wall_count;
    let proposalCount = existing.proposal_count;

    if (patch.doc) {
      const docWithName: BimDocument = {
        ...patch.doc,
        meta: { ...patch.doc.meta, project_name: nextName },
      };
      nextDocJson = JSON.stringify(docWithName);
      usableArea = Number(docWithName.meta?.usable_area_m2) || 0;
      wallCount = docWithName.base_structure?.walls?.length || 0;
      proposalCount = docWithName.design_proposals?.length || 0;
    } else if (patch.name !== undefined) {
      try {
        const parsed = JSON.parse(existing.doc_json) as BimDocument;
        parsed.meta = { ...parsed.meta, project_name: nextName };
        nextDocJson = JSON.stringify(parsed);
      } catch {
        // Ignore malformed doc json
      }
    }

    const nextMetaJson =
      patch.workspaceMeta !== undefined
        ? JSON.stringify(patch.workspaceMeta)
        : existing.workspace_meta_json;

    this.db
      .prepare(
        `UPDATE projects
         SET name = ?, doc_json = ?, workspace_meta_json = ?,
             usable_area_m2 = ?, wall_count = ?, proposal_count = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .run(
        nextName,
        nextDocJson,
        nextMetaJson,
        usableArea,
        wallCount,
        proposalCount,
        now,
        projectId,
        userId
      );

    const countRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM project_renders WHERE project_id = ?')
      .get(projectId) as { cnt: number };

    return {
      id: projectId,
      name: nextName,
      usableAreaM2: usableArea,
      wallCount,
      proposalCount,
      renderCount: countRow?.cnt || 0,
      createdAt: existing.created_at,
      updatedAt: now,
    };
  }

  deleteProject(userId: string, projectId: string): void {
    const info = this.db
      .prepare('DELETE FROM projects WHERE id = ? AND user_id = ?')
      .run(projectId, userId);

    if (info.changes === 0) {
      throw new StorageError(404, '项目不存在或无访问权限');
    }

    const projectDir = path.join(this.rendersDir, userId, projectId);
    fs.rmSync(projectDir, { recursive: true, force: true });
    const designPlansProjectDir = path.join(this.designPlansDir, userId, projectId);
    fs.rmSync(designPlansProjectDir, { recursive: true, force: true });
  }

  // ---- Renders & Quota ----

  getStorageQuotaBytes(): number {
    const mb = Number(process.env.USER_STORAGE_QUOTA_MB);
    const validMb = Number.isFinite(mb) && mb > 0 ? mb : 500;
    return Math.round(validMb * MB);
  }

  getUserStorageUsageBytes(userId: string): number {
    const renderRow = this.db
      .prepare(
        'SELECT COALESCE(SUM(image_bytes + clay_bytes), 0) AS total_bytes FROM project_renders WHERE user_id = ?'
      )
      .get(userId) as { total_bytes: number } | undefined;
    const planRow = this.db
      .prepare(
        'SELECT COALESCE(SUM(image_bytes), 0) AS total_bytes FROM project_design_plans WHERE user_id = ?'
      )
      .get(userId) as { total_bytes: number } | undefined;
    return (Number(renderRow?.total_bytes) || 0) + (Number(planRow?.total_bytes) || 0);
  }

  saveProjectRender(
    userId: string,
    projectId: string,
    input: SaveProjectRenderInput
  ): GeneratedRenderItem {
    const proj = this.db
      .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .get(projectId, userId) as { id: string } | undefined;
    if (!proj) {
      throw new StorageError(404, '目标项目不存在或无访问权限');
    }

    // Fixed 5-slot overwrite model: at most 1 active render per (project_id, slot_id)
    const existingRow = this.db
      .prepare(
        `SELECT id, image_path, image_bytes, clay_path, clay_mime, clay_bytes
         FROM project_renders
         WHERE project_id = ? AND user_id = ? AND slot_id = ?`
      )
      .get(projectId, userId, input.slotId) as
      | {
          id: string;
          image_path: string;
          image_bytes: number;
          clay_path: string | null;
          clay_mime: string | null;
          clay_bytes: number;
        }
      | undefined;

    const decodedImage = decodeImageDataPayload(input.imageDataUrl, 'image/png');
    const clayInputRaw = typeof input.clayDataUrl === 'string' ? input.clayDataUrl.trim() : '';
    const isExistingClayUrl = clayInputRaw.startsWith('/api/projects/');
    const decodedClay =
      clayInputRaw && !isExistingClayUrl
        ? decodeImageDataPayload(clayInputRaw, 'image/png')
        : null;

    const preserveExistingClay = Boolean(isExistingClayUrl && existingRow?.clay_path);
    const replacedBytes =
      (existingRow?.image_bytes || 0) +
      (preserveExistingClay ? 0 : existingRow?.clay_bytes || 0);
    const newBytes = decodedImage.buffer.length + (decodedClay?.buffer.length || 0);
    const currentBytes = this.getUserStorageUsageBytes(userId);
    const quotaBytes = this.getStorageQuotaBytes();
    if (currentBytes - replacedBytes + newBytes > quotaBytes) {
      const quotaMb = Math.round(quotaBytes / MB);
      throw new StorageError(
        413,
        `云端图片存储空间已超出配额（上限 ${quotaMb} MB），请先删除部分旧效果图或旧项目后重试`,
        'STORAGE_QUOTA_EXCEEDED'
      );
    }

    const renderId =
      input.id && /^[a-zA-Z0-9_-]{8,64}$/.test(input.id) ? input.id : crypto.randomUUID();
    const createdAt = input.createdAt || Date.now();

    const projectDir = path.join(this.rendersDir, userId, projectId);
    fs.mkdirSync(projectDir, { recursive: true });

    const imageRelPath = path.join(userId, projectId, `${renderId}.${decodedImage.ext}`);
    fs.writeFileSync(path.join(this.rendersDir, imageRelPath), decodedImage.buffer);

    let clayRelPath: string | null = null;
    let clayMime: string | null = null;
    let clayBytes = 0;
    if (decodedClay) {
      clayRelPath = path.join(userId, projectId, `${renderId}_clay.${decodedClay.ext}`);
      fs.writeFileSync(path.join(this.rendersDir, clayRelPath), decodedClay.buffer);
      clayMime = decodedClay.mimeType;
      clayBytes = decodedClay.buffer.length;
    } else if (preserveExistingClay && existingRow?.clay_path) {
      clayRelPath = existingRow.clay_path;
      clayMime = existingRow.clay_mime || 'image/png';
      clayBytes = existingRow.clay_bytes || 0;
    }

    const resolution = input.resolution || '2K';
    const extraMetaJson = JSON.stringify({
      proposalName: input.proposalName || '定案方案',
      isStyleAnchor: Boolean(input.isStyleAnchor),
      usedStyleAnchor: Boolean(input.usedStyleAnchor),
      usedHiddenWall: Boolean(input.usedHiddenWall),
    });

    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existingRow) {
        this.db
          .prepare('DELETE FROM project_renders WHERE id = ? AND project_id = ? AND user_id = ?')
          .run(existingRow.id, projectId, userId);
      }

      this.db
        .prepare(
          `INSERT INTO project_renders (
             id, project_id, user_id, proposal_id, slot_id, slot_label,
             room_id, room_label, style_id, style_label, lighting_label,
             aspect_ratio, image_size, prompt_text, extra_meta_json, model_notes,
             parent_render_id, edit_instruction, is_inpaint_edit,
             image_path, image_mime, image_bytes,
             clay_path, clay_mime, clay_bytes, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          renderId,
          projectId,
          userId,
          input.proposalId,
          input.slotId,
          input.slotLabel,
          input.roomId,
          input.roomLabel,
          input.styleId,
          input.styleLabel,
          input.lightingLabel,
          input.aspectRatio,
          resolution,
          input.promptText || '',
          extraMetaJson,
          input.modelNotes || null,
          input.parentRenderId || null,
          input.editInstruction || null,
          input.isInpaintEdit ? 1 : 0,
          imageRelPath,
          decodedImage.mimeType,
          decodedImage.buffer.length,
          clayRelPath,
          clayMime,
          clayBytes,
          createdAt
        );

      this.db
        .prepare('UPDATE projects SET updated_at = ? WHERE id = ? AND user_id = ?')
        .run(createdAt, projectId, userId);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      // Clean up newly written files if transaction fails
      for (const rel of [imageRelPath, decodedClay ? clayRelPath : null]) {
        if (!rel) continue;
        const abs = path.resolve(this.rendersDir, rel);
        if (abs.startsWith(this.rendersDir + path.sep)) {
          fs.rmSync(abs, { force: true });
        }
      }
      throw err;
    }

    // Remove replaced disk files after commit succeeds
    if (existingRow) {
      const obsoleteFiles: Array<string | null> = [
        existingRow.image_path !== imageRelPath ? existingRow.image_path : null,
        existingRow.clay_path && existingRow.clay_path !== clayRelPath
          ? existingRow.clay_path
          : null,
      ];
      for (const rel of obsoleteFiles) {
        if (!rel) continue;
        const abs = path.resolve(this.rendersDir, rel);
        if (abs.startsWith(this.rendersDir + path.sep)) {
          fs.rmSync(abs, { force: true });
        }
      }
    }

    return {
      id: renderId,
      proposalId: input.proposalId,
      proposalName: input.proposalName || '定案方案',
      slotId: input.slotId as GeneratedRenderItem['slotId'],
      slotLabel: input.slotLabel,
      roomId: input.roomId,
      roomLabel: input.roomLabel,
      styleId: input.styleId as RenderStyleId,
      styleLabel: input.styleLabel,
      lightingLabel: input.lightingLabel,
      aspectRatio: input.aspectRatio,
      resolution,
      imageDataUrl: `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(renderId)}/file?kind=image`,
      clayDataUrl: clayRelPath
        ? `/api/projects/${encodeURIComponent(projectId)}/renders/${encodeURIComponent(renderId)}/file?kind=clay`
        : null,
      isStyleAnchor: Boolean(input.isStyleAnchor),
      usedStyleAnchor: Boolean(input.usedStyleAnchor),
      usedHiddenWall: Boolean(input.usedHiddenWall),
      createdAt,
      ...(input.modelNotes ? { modelNotes: input.modelNotes } : {}),
      ...(input.parentRenderId ? { parentRenderId: input.parentRenderId } : {}),
      ...(input.editInstruction ? { editInstruction: input.editInstruction } : {}),
      ...(input.isInpaintEdit ? { isInpaintEdit: true } : {}),
    };
  }

  deleteProjectRender(userId: string, projectId: string, renderId: string): void {
    const row = this.db
      .prepare(
        `SELECT image_path, clay_path FROM project_renders
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .get(renderId, projectId, userId) as
      | { image_path: string; clay_path: string | null }
      | undefined;

    if (!row) {
      throw new StorageError(404, '效果图记录不存在或无权删除');
    }

    this.db
      .prepare('DELETE FROM project_renders WHERE id = ? AND project_id = ? AND user_id = ?')
      .run(renderId, projectId, userId);

    for (const rel of [row.image_path, row.clay_path]) {
      if (!rel) continue;
      const abs = path.resolve(this.rendersDir, rel);
      if (abs.startsWith(this.rendersDir + path.sep)) {
        fs.rmSync(abs, { force: true });
      }
    }
  }

  getRenderFilePath(
    userId: string,
    projectId: string,
    renderId: string,
    kind: 'image' | 'clay'
  ): { filePath: string; mimeType: string } {
    const row = this.db
      .prepare(
        `SELECT image_path, image_mime, clay_path, clay_mime
         FROM project_renders
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .get(renderId, projectId, userId) as
      | {
          image_path: string;
          image_mime: string;
          clay_path: string | null;
          clay_mime: string | null;
        }
      | undefined;

    if (!row) {
      throw new StorageError(404, '效果图文件不存在');
    }

    const rel = kind === 'clay' ? row.clay_path : row.image_path;
    const mimeType = kind === 'clay' ? row.clay_mime || 'image/png' : row.image_mime || 'image/png';
    if (!rel) {
      throw new StorageError(404, '该版本未包含 3D 白模底图');
    }

    const absPath = path.resolve(this.rendersDir, rel);
    if (!absPath.startsWith(this.rendersDir + path.sep) || !fs.existsSync(absPath)) {
      throw new StorageError(404, '磁盘图片文件已不存在');
    }
    return { filePath: absPath, mimeType };
  }

  // ---- 2D Colored Design Plans ----

  listProjectDesignPlans(userId: string, projectId: string): DesignPlanAsset[] {
    const rows = this.db
      .prepare(
        `SELECT id, plan_id, plan_name, direction_focus, proposal_id, batch_id, image_mime, created_at
         FROM project_design_plans
         WHERE project_id = ? AND user_id = ?
         ORDER BY created_at DESC`
      )
      .all(projectId, userId) as Array<{
      id: string;
      plan_id: string;
      plan_name: string;
      direction_focus: string;
      proposal_id: string | null;
      batch_id: string | null;
      image_mime: string;
      created_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      planId: r.plan_id,
      planName: r.plan_name,
      directionFocus: r.direction_focus || '',
      mimeType: r.image_mime || 'image/png',
      imageDataUrl: `/api/projects/${encodeURIComponent(projectId)}/design-plans/${encodeURIComponent(r.id)}/file`,
      proposalId: r.proposal_id || null,
      batchId: r.batch_id || null,
      createdAt: r.created_at,
      persisted: true,
    }));
  }

  saveProjectDesignPlansBatch(
    userId: string,
    projectId: string,
    inputs: SaveProjectDesignPlanInput[],
    options?: { replaceUnlinkedDrafts?: boolean }
  ): DesignPlanAsset[] {
    const proj = this.db
      .prepare('SELECT id FROM projects WHERE id = ? AND user_id = ?')
      .get(projectId, userId) as { id: string } | undefined;
    if (!proj) {
      throw new StorageError(404, '目标项目不存在或无访问权限');
    }
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new StorageError(400, '缺少需要保存的 2D 彩平图数据');
    }

    const replaceUnlinkedDrafts = options?.replaceUnlinkedDrafts !== false;
    const staleDraftRows = replaceUnlinkedDrafts
      ? (this.db
          .prepare(
            `SELECT id, image_path, image_bytes
             FROM project_design_plans
             WHERE project_id = ? AND user_id = ? AND (proposal_id IS NULL OR proposal_id = '')`
          )
          .all(projectId, userId) as Array<{
          id: string;
          image_path: string;
          image_bytes: number;
        }>)
      : [];

    const decodedItems = inputs.map((item, idx) => {
      const decoded = decodeImageDataPayload(item.imageDataUrl, 'image/png');
      const id =
        item.id && /^[a-zA-Z0-9_-]{8,64}$/.test(item.id) ? item.id : crypto.randomUUID();
      const createdAt = (item.createdAt || Date.now()) + idx;
      return {
        id,
        planId: item.planId || `design_plan_${idx + 1}`,
        planName: item.planName || `2D 彩平方案 ${idx + 1}`,
        directionFocus: item.directionFocus || '',
        proposalId: item.proposalId || null,
        batchId: item.batchId || null,
        createdAt,
        decoded,
      };
    });

    const replacedBytes = staleDraftRows.reduce((sum, r) => sum + (Number(r.image_bytes) || 0), 0);
    const newBytes = decodedItems.reduce((sum, it) => sum + it.decoded.buffer.length, 0);
    const currentBytes = this.getUserStorageUsageBytes(userId);
    const quotaBytes = this.getStorageQuotaBytes();
    if (currentBytes - replacedBytes + newBytes > quotaBytes) {
      const quotaMb = Math.round(quotaBytes / MB);
      throw new StorageError(
        413,
        `云端图片存储空间已超出配额（上限 ${quotaMb} MB），请先删除部分旧图片或旧项目后重试`,
        'STORAGE_QUOTA_EXCEEDED'
      );
    }

    const projectDir = path.join(this.designPlansDir, userId, projectId);
    fs.mkdirSync(projectDir, { recursive: true });

    const writtenRelPaths: string[] = [];
    const preparedRows = decodedItems.map((it) => {
      const relPath = path.join(userId, projectId, `${it.id}.${it.decoded.ext}`);
      fs.writeFileSync(path.join(this.designPlansDir, relPath), it.decoded.buffer);
      writtenRelPaths.push(relPath);
      return { ...it, relPath };
    });

    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (replaceUnlinkedDrafts && staleDraftRows.length > 0) {
        this.db
          .prepare(
            `DELETE FROM project_design_plans
             WHERE project_id = ? AND user_id = ? AND (proposal_id IS NULL OR proposal_id = '')`
          )
          .run(projectId, userId);
      }

      const insertStmt = this.db.prepare(
        `INSERT INTO project_design_plans (
           id, project_id, user_id, plan_id, plan_name, direction_focus,
           proposal_id, batch_id, image_path, image_mime, image_bytes, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of preparedRows) {
        insertStmt.run(
          row.id,
          projectId,
          userId,
          row.planId,
          row.planName,
          row.directionFocus,
          row.proposalId,
          row.batchId,
          row.relPath,
          row.decoded.mimeType,
          row.decoded.buffer.length,
          row.createdAt
        );
      }

      this.db
        .prepare('UPDATE projects SET updated_at = ? WHERE id = ? AND user_id = ?')
        .run(now, projectId, userId);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      for (const rel of writtenRelPaths) {
        const abs = path.resolve(this.designPlansDir, rel);
        if (abs.startsWith(this.designPlansDir + path.sep)) {
          fs.rmSync(abs, { force: true });
        }
      }
      throw err;
    }

    // Remove replaced draft files from disk after transaction commit
    for (const stale of staleDraftRows) {
      if (!stale.image_path) continue;
      const abs = path.resolve(this.designPlansDir, stale.image_path);
      if (abs.startsWith(this.designPlansDir + path.sep)) {
        fs.rmSync(abs, { force: true });
      }
    }

    return this.listProjectDesignPlans(userId, projectId);
  }

  linkDesignPlanToProposal(
    userId: string,
    projectId: string,
    designPlanId: string,
    proposalId: string
  ): DesignPlanAsset {
    const existing = this.db
      .prepare(
        `SELECT id, plan_id, plan_name, direction_focus, batch_id, image_mime, created_at
         FROM project_design_plans
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .get(designPlanId, projectId, userId) as
      | {
          id: string;
          plan_id: string;
          plan_name: string;
          direction_focus: string;
          batch_id: string | null;
          image_mime: string;
          created_at: number;
        }
      | undefined;

    if (!existing) {
      throw new StorageError(404, '彩平图记录不存在或无访问权限');
    }

    this.db
      .prepare(
        `UPDATE project_design_plans
         SET proposal_id = ?
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .run(proposalId, designPlanId, projectId, userId);

    this.db
      .prepare('UPDATE projects SET updated_at = ? WHERE id = ? AND user_id = ?')
      .run(Date.now(), projectId, userId);

    return {
      id: existing.id,
      planId: existing.plan_id,
      planName: existing.plan_name,
      directionFocus: existing.direction_focus || '',
      mimeType: existing.image_mime || 'image/png',
      imageDataUrl: `/api/projects/${encodeURIComponent(projectId)}/design-plans/${encodeURIComponent(existing.id)}/file`,
      proposalId,
      batchId: existing.batch_id || null,
      createdAt: existing.created_at,
      persisted: true,
    };
  }

  deleteProjectDesignPlan(userId: string, projectId: string, designPlanId: string): void {
    const row = this.db
      .prepare(
        `SELECT image_path FROM project_design_plans
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .get(designPlanId, projectId, userId) as { image_path: string } | undefined;

    if (!row) {
      throw new StorageError(404, '彩平图记录不存在或无权删除');
    }

    this.db
      .prepare(
        'DELETE FROM project_design_plans WHERE id = ? AND project_id = ? AND user_id = ?'
      )
      .run(designPlanId, projectId, userId);

    if (row.image_path) {
      const abs = path.resolve(this.designPlansDir, row.image_path);
      if (abs.startsWith(this.designPlansDir + path.sep)) {
        fs.rmSync(abs, { force: true });
      }
    }
  }

  getDesignPlanFilePath(
    userId: string,
    projectId: string,
    designPlanId: string
  ): { filePath: string; mimeType: string } {
    const row = this.db
      .prepare(
        `SELECT image_path, image_mime
         FROM project_design_plans
         WHERE id = ? AND project_id = ? AND user_id = ?`
      )
      .get(designPlanId, projectId, userId) as
      | { image_path: string; image_mime: string }
      | undefined;

    if (!row || !row.image_path) {
      throw new StorageError(404, '彩平图文件不存在');
    }

    const absPath = path.resolve(this.designPlansDir, row.image_path);
    if (!absPath.startsWith(this.designPlansDir + path.sep) || !fs.existsSync(absPath)) {
      throw new StorageError(404, '磁盘彩平图文件已不存在');
    }
    return { filePath: absPath, mimeType: row.image_mime || 'image/png' };
  }
}
