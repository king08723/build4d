import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CopyCheck,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  MODEL_SLOT_META,
  MODEL_VENDOR_PRESETS,
  type ModelProtocol,
  type ModelSlotId,
  type ModelVendorPreset,
  type PublicUserModelConfig,
  type RenderEndpointMode,
  type TestModelConnectionResult,
  type UpdateUserModelConfigPayload,
  createDefaultPublicUserModelConfig,
  defaultModelForSlot,
} from '../shared/modelConfig';

interface ModelSettingsModalProps {
  open: boolean;
  config: PublicUserModelConfig | null;
  highlightSlot?: ModelSlotId | null;
  reasonHint?: string | null;
  onClose: () => void;
  onSaved: (nextConfig: PublicUserModelConfig) => void;
  onNotify?: (msg: string) => void;
}

interface SharedDraft {
  protocol: ModelProtocol;
  baseUrl: string;
  apiKeyInput: string;
  clearApiKey: boolean;
  hasSavedKey: boolean;
  apiKeyHint: string;
}

interface SlotDraft {
  useShared: boolean;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  apiKeyInput: string;
  clearApiKey: boolean;
  hasSavedKey: boolean;
  apiKeyHint: string;
  imageEndpointMode: RenderEndpointMode;
}

function buildDraftFromPublic(cfg: PublicUserModelConfig): {
  shared: SharedDraft;
  slots: Record<ModelSlotId, SlotDraft>;
} {
  return {
    shared: {
      protocol: cfg.shared.protocol,
      baseUrl: cfg.shared.baseUrl,
      apiKeyInput: '',
      clearApiKey: false,
      hasSavedKey: cfg.shared.hasApiKey,
      apiKeyHint: cfg.shared.apiKeyHint,
    },
    slots: {
      vision: {
        useShared: cfg.slots.vision.useShared,
        protocol: cfg.slots.vision.protocol,
        baseUrl: cfg.slots.vision.baseUrl,
        model: cfg.slots.vision.model,
        apiKeyInput: '',
        clearApiKey: false,
        hasSavedKey: cfg.slots.vision.hasApiKey,
        apiKeyHint: cfg.slots.vision.apiKeyHint,
        imageEndpointMode: 'auto',
      },
      planning: {
        useShared: cfg.slots.planning.useShared,
        protocol: cfg.slots.planning.protocol,
        baseUrl: cfg.slots.planning.baseUrl,
        model: cfg.slots.planning.model,
        apiKeyInput: '',
        clearApiKey: false,
        hasSavedKey: cfg.slots.planning.hasApiKey,
        apiKeyHint: cfg.slots.planning.apiKeyHint,
        imageEndpointMode: 'auto',
      },
      render: {
        useShared: cfg.slots.render.useShared,
        protocol: cfg.slots.render.protocol,
        baseUrl: cfg.slots.render.baseUrl,
        model: cfg.slots.render.model,
        apiKeyInput: '',
        clearApiKey: false,
        hasSavedKey: cfg.slots.render.hasApiKey,
        apiKeyHint: cfg.slots.render.apiKeyHint,
        imageEndpointMode: cfg.slots.render.imageEndpointMode || 'auto',
      },
    },
  };
}

const SLOT_CODES: Record<ModelSlotId, string> = {
  vision: 'CFG-01 · VISION',
  planning: 'CFG-02 · PLAN',
  render: 'CFG-03 · RENDER',
};

export const ModelSettingsModal: React.FC<ModelSettingsModalProps> = ({
  open,
  config,
  highlightSlot,
  reasonHint,
  onClose,
  onSaved,
  onNotify,
}) => {
  const initial = buildDraftFromPublic(config || createDefaultPublicUserModelConfig());
  const [shared, setShared] = useState<SharedDraft>(initial.shared);
  const [slots, setSlots] = useState<Record<ModelSlotId, SlotDraft>>(initial.slots);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testingSlot, setTestingSlot] = useState<ModelSlotId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<ModelSlotId, TestModelConnectionResult>>
  >({});

  useEffect(() => {
    if (!open) return;
    const next = buildDraftFromPublic(config || createDefaultPublicUserModelConfig());
    setShared(next.shared);
    setSlots(next.slots);
    setActivePresetId(null);
    setSaveError(null);
    setTestResults({});
  }, [open, config]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const applyPreset = (preset: ModelVendorPreset) => {
    setActivePresetId(preset.id);
    setTestResults({});
    setShared((prev) => ({
      ...prev,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
    }));
    setSlots((prev) => ({
      vision: {
        ...prev.vision,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.vision,
      },
      planning: {
        ...prev.planning,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.planning,
      },
      render: {
        ...prev.render,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.render,
      },
    }));
  };

  const handleApplySharedToAll = () => {
    setSlots((prev) => ({
      vision: {
        ...prev.vision,
        useShared: true,
        protocol: shared.protocol,
        baseUrl: shared.baseUrl,
        model: prev.vision.model || defaultModelForSlot(shared.protocol, 'vision'),
      },
      planning: {
        ...prev.planning,
        useShared: true,
        protocol: shared.protocol,
        baseUrl: shared.baseUrl,
        model: prev.planning.model || defaultModelForSlot(shared.protocol, 'planning'),
      },
      render: {
        ...prev.render,
        useShared: true,
        protocol: shared.protocol,
        baseUrl: shared.baseUrl,
        model: prev.render.model || defaultModelForSlot(shared.protocol, 'render'),
      },
    }));
    onNotify?.('已将默认协议与地址同步至全部 3 个任务槽位');
  };

  const handleTestSlot = async (slotId: ModelSlotId) => {
    const s = slots[slotId];
    const effectiveProtocol = s.useShared ? shared.protocol : s.protocol;
    const effectiveBaseUrl = s.useShared
      ? shared.baseUrl
      : s.baseUrl || (s.protocol === shared.protocol ? shared.baseUrl : '');

    let apiKeyToSend = '';
    let useSavedKey = false;
    let useSavedSharedKey = false;

    if (s.useShared) {
      if (shared.apiKeyInput.trim()) {
        apiKeyToSend = shared.apiKeyInput.trim();
      } else if (shared.hasSavedKey && !shared.clearApiKey) {
        useSavedSharedKey = true;
      }
    } else {
      if (s.apiKeyInput.trim()) {
        apiKeyToSend = s.apiKeyInput.trim();
      } else if (s.hasSavedKey && !s.clearApiKey) {
        useSavedKey = true;
      } else if (s.protocol === shared.protocol) {
        if (shared.apiKeyInput.trim()) {
          apiKeyToSend = shared.apiKeyInput.trim();
        } else if (shared.hasSavedKey && !shared.clearApiKey) {
          useSavedSharedKey = true;
        }
      }
    }

    setTestingSlot(slotId);
    try {
      const res = await fetch('/api/settings/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slot: slotId,
          protocol: effectiveProtocol,
          baseUrl: effectiveBaseUrl,
          model: s.model.trim() || defaultModelForSlot(effectiveProtocol, slotId),
          ...(apiKeyToSend ? { apiKey: apiKeyToSend } : {}),
          useSavedKey,
          useSavedSharedKey,
          ...(slotId === 'render' ? { imageEndpointMode: s.imageEndpointMode } : {}),
        }),
      });
      const result = (await res.json()) as TestModelConnectionResult & { error?: string };
      setTestResults((prev) => ({
        ...prev,
        [slotId]: {
          ok: Boolean(result.ok),
          latencyMs: Number(result.latencyMs) || 0,
          message: result.message || result.error || '测试未返回说明',
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [slotId]: {
          ok: false,
          latencyMs: 0,
          message: err instanceof Error ? err.message : '测试请求失败',
        },
      }));
    } finally {
      setTestingSlot(null);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const payload: UpdateUserModelConfigPayload = {
        shared: {
          protocol: shared.protocol,
          baseUrl: shared.baseUrl.trim(),
          ...(shared.apiKeyInput.trim() ? { apiKey: shared.apiKeyInput.trim() } : {}),
          ...(shared.clearApiKey ? { clearApiKey: true } : {}),
        },
        slots: {
          vision: {
            useShared: slots.vision.useShared,
            protocol: slots.vision.protocol,
            baseUrl: slots.vision.baseUrl.trim(),
            model: slots.vision.model.trim(),
            ...(slots.vision.apiKeyInput.trim() ? { apiKey: slots.vision.apiKeyInput.trim() } : {}),
            ...(slots.vision.clearApiKey ? { clearApiKey: true } : {}),
          },
          planning: {
            useShared: slots.planning.useShared,
            protocol: slots.planning.protocol,
            baseUrl: slots.planning.baseUrl.trim(),
            model: slots.planning.model.trim(),
            ...(slots.planning.apiKeyInput.trim()
              ? { apiKey: slots.planning.apiKeyInput.trim() }
              : {}),
            ...(slots.planning.clearApiKey ? { clearApiKey: true } : {}),
          },
          render: {
            useShared: slots.render.useShared,
            protocol: slots.render.protocol,
            baseUrl: slots.render.baseUrl.trim(),
            model: slots.render.model.trim(),
            imageEndpointMode: slots.render.imageEndpointMode,
            ...(slots.render.apiKeyInput.trim() ? { apiKey: slots.render.apiKeyInput.trim() } : {}),
            ...(slots.render.clearApiKey ? { clearApiKey: true } : {}),
          },
        },
      };

      const res = await fetch('/api/settings/models', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as PublicUserModelConfig & {
        error?: string;
      };
      if (!res.ok || !data.slots) {
        throw new Error(data.error || '保存模型配置失败');
      }
      onSaved(data);
      onNotify?.('模型配置已加密保存至云端');
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '保存模型配置失败');
    } finally {
      setSaving(false);
    }
  };

  const activePreset = MODEL_VENDOR_PRESETS.find((p) => p.id === activePresetId) || null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/65 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="多模型配置中心"
        className="atelier-enter relative w-full max-w-[1060px] max-h-[90vh] flex flex-col rounded-sm border overflow-hidden"
        style={{
          backgroundColor: 'var(--app-surface)',
          borderColor: 'var(--app-border-strong)',
          boxShadow: '0 28px 75px -24px rgba(15, 23, 42, 0.5)',
        }}
      >
        {/* Title-Block Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-4 shrink-0"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-mono text-[10px] tracking-[0.16em] uppercase text-blue-600 shrink-0">
              MODEL ROUTER · 3 SLOTS
            </span>
            <span aria-hidden="true" className="h-3.5 w-px bg-slate-300/60" />
            <h2 className="font-editorial text-base font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
              多模型配置中心（BYOK 加密托管）
            </h2>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="关闭模型设置"
            className="w-7 h-7 rounded-xs border flex items-center justify-center transition-colors cursor-pointer hover:bg-slate-100 shrink-0"
            style={{ borderColor: 'var(--app-border)', color: 'var(--app-ink-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Preset Strip */}
        <div
          className="px-5 py-3 border-b shrink-0"
          style={{
            borderColor: 'var(--app-border)',
            backgroundColor: 'var(--app-surface-subtle)',
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-2">
            <span
              className="font-mono text-[10px] tracking-[0.14em] uppercase"
              style={{ color: 'var(--app-ink-muted)' }}
            >
              快速厂商预设 · 一键填充协议 / 接口地址 / 推荐模型
            </span>
            {activePreset && (
              <span className="text-[11px] text-blue-600 truncate">{activePreset.note}</span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {MODEL_VENDOR_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={`px-2.5 py-2 rounded-xs border text-left transition-all cursor-pointer ${
                    selected ? 'border-blue-600 ring-1 ring-blue-600/30' : 'hover:border-blue-500/50'
                  }`}
                  style={{
                    borderColor: selected ? undefined : 'var(--app-border)',
                    backgroundColor: 'var(--app-surface)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
                      {preset.label}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-1">
                    <span className="font-mono text-[9px] uppercase text-blue-600">
                      {preset.protocol}
                    </span>
                    <span className="text-[10px] truncate" style={{ color: 'var(--app-ink-faint)' }}>
                      {preset.badge}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Asymmetric 36% / 64% Console Body */}
        <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 lg:grid-cols-[36%_64%]">
          {/* Left Bus: Shared Default Credentials */}
          <div
            className="p-5 border-b lg:border-b-0 lg:border-r flex flex-col justify-between gap-4"
            style={{ borderColor: 'var(--app-border)' }}
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-blue-600">
                  BUS-00 · 统一默认配置
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-mono"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  <ShieldCheck className="w-3 h-3 text-emerald-600" />
                  AES-256-GCM
                </span>
              </div>

              {reasonHint && (
                <div className="px-3 py-2 rounded-xs border border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-600">
                  {reasonHint}
                </div>
              )}

              <div>
                <label
                  className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1.5"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  默认接口协议
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['gemini', 'openai'] as const).map((proto) => {
                    const active = shared.protocol === proto;
                    return (
                      <button
                        key={proto}
                        type="button"
                        onClick={() =>
                          setShared((prev) => ({
                            ...prev,
                            protocol: proto,
                            baseUrl:
                              prev.baseUrl === 'https://generativelanguage.googleapis.com' && proto === 'openai'
                                ? 'https://api.openai.com/v1'
                                : prev.baseUrl === 'https://api.openai.com/v1' && proto === 'gemini'
                                  ? 'https://generativelanguage.googleapis.com'
                                  : prev.baseUrl,
                          }))
                        }
                        className={`h-8 px-2.5 rounded-xs border text-xs font-medium cursor-pointer transition-colors ${
                          active ? 'border-blue-600 bg-blue-600 text-white' : ''
                        }`}
                        style={
                          active
                            ? undefined
                            : {
                                borderColor: 'var(--app-border-strong)',
                                backgroundColor: 'var(--app-surface-subtle)',
                                color: 'var(--app-ink-secondary)',
                              }
                        }
                      >
                        {proto === 'gemini' ? 'Gemini 原生' : 'OpenAI 兼容'}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1.5"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  默认 Base URL（中转/网关地址）
                </label>
                <input
                  type="url"
                  value={shared.baseUrl}
                  onChange={(e) => setShared((prev) => ({ ...prev, baseUrl: e.target.value }))}
                  placeholder={
                    shared.protocol === 'gemini'
                      ? 'https://generativelanguage.googleapis.com'
                      : 'https://api.openai.com/v1'
                  }
                  className="w-full h-9 px-3 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                  style={{
                    borderColor: 'var(--app-border-strong)',
                    backgroundColor: 'var(--app-surface-subtle)',
                    color: 'var(--app-ink)',
                  }}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    className="font-mono text-[10px] tracking-[0.12em] uppercase"
                    style={{ color: 'var(--app-ink-muted)' }}
                  >
                    默认 API Key
                  </label>
                  {shared.hasSavedKey && !shared.clearApiKey && (
                    <button
                      type="button"
                      onClick={() =>
                        setShared((prev) => ({
                          ...prev,
                          apiKeyInput: '',
                          clearApiKey: true,
                        }))
                      }
                      className="inline-flex items-center gap-1 text-[10px] text-red-500 hover:underline cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      清除已存密钥
                    </button>
                  )}
                </div>
                <div className="relative">
                  <KeyRound
                    className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--app-ink-faint)' }}
                  />
                  <input
                    type="password"
                    autoComplete="off"
                    value={shared.apiKeyInput}
                    onChange={(e) =>
                      setShared((prev) => ({
                        ...prev,
                        apiKeyInput: e.target.value,
                        clearApiKey: false,
                      }))
                    }
                    placeholder={
                      shared.clearApiKey
                        ? '已标记清空，保存后生效'
                        : shared.hasSavedKey
                          ? `已加密保存（${shared.apiKeyHint}），留空保持不变`
                          : '粘贴您的 API Key（仅服务端加密保存）'
                    }
                    className="w-full h-9 pl-8 pr-3 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                    style={{
                      borderColor: 'var(--app-border-strong)',
                      backgroundColor: 'var(--app-surface-subtle)',
                      color: 'var(--app-ink)',
                    }}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={handleApplySharedToAll}
                className="w-full h-8 px-3 rounded-xs border text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer hover:border-blue-600"
                style={{
                  borderColor: 'var(--app-border-strong)',
                  backgroundColor: 'var(--app-surface-subtle)',
                  color: 'var(--app-ink)',
                }}
              >
                <CopyCheck className="w-3.5 h-3.5 text-blue-600" />
                一键应用到全部 3 个槽位
              </button>
            </div>

            <div
              className="p-3 rounded-xs border text-[11px] leading-relaxed"
              style={{
                borderColor: 'var(--app-border)',
                backgroundColor: 'var(--app-surface-subtle)',
                color: 'var(--app-ink-muted)',
              }}
            >
              提示：若您使用聚合网关（如 OneAPI / NewAPI / 硅基流动），只需填写左侧默认配置，再在右侧确认各槽位 Model ID 即可；也可为某个槽位开启「独立覆盖」混搭不同厂商。
            </div>
          </div>

          {/* Right Panel: 3 Precision Slot Cards */}
          <div className="p-5 space-y-3.5">
            {MODEL_SLOT_META.map((meta) => {
              const slotId = meta.id;
              const s = slots[slotId];
              const isHighlighted = highlightSlot === slotId;
              const testRes = testResults[slotId];
              const isTesting = testingSlot === slotId;

              return (
                <div
                  key={slotId}
                  className={`p-4 rounded-xs border transition-colors ${
                    isHighlighted ? 'border-amber-500 ring-1 ring-amber-500/35' : ''
                  }`}
                  style={{
                    borderColor: isHighlighted ? undefined : 'var(--app-border-strong)',
                    backgroundColor: 'var(--app-surface-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-blue-600">
                          {SLOT_CODES[slotId]}
                        </span>
                        <h3 className="text-xs font-semibold" style={{ color: 'var(--app-ink)' }}>
                          {meta.title}
                        </h3>
                      </div>
                      <p className="mt-0.5 text-[11px]" style={{ color: 'var(--app-ink-muted)' }}>
                        {meta.subtitle}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setSlots((prev) => ({
                            ...prev,
                            [slotId]: {
                              ...prev[slotId],
                              useShared: !prev[slotId].useShared,
                            },
                          }))
                        }
                        className={`h-7 px-2.5 rounded-xs border text-[11px] font-medium cursor-pointer transition-colors ${
                          s.useShared ? '' : 'border-blue-600 text-blue-600'
                        }`}
                        style={
                          s.useShared
                            ? {
                                borderColor: 'var(--app-border-strong)',
                                backgroundColor: 'var(--app-surface)',
                                color: 'var(--app-ink-secondary)',
                              }
                            : { backgroundColor: 'var(--app-surface)' }
                        }
                      >
                        {s.useShared ? '继承默认配置' : '已开启独立覆盖'}
                      </button>

                      <button
                        type="button"
                        disabled={isTesting}
                        onClick={() => void handleTestSlot(slotId)}
                        className="h-7 px-2.5 rounded-xs border border-blue-600/40 bg-blue-600/10 hover:bg-blue-600/20 text-blue-600 text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        {isTesting ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <PlugZap className="w-3 h-3" />
                        )}
                        测试连通
                      </button>
                    </div>
                  </div>

                  {/* Slot Model ID & Render Mode */}
                  <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label
                        className="block font-mono text-[10px] tracking-[0.1em] uppercase mb-1"
                        style={{ color: 'var(--app-ink-muted)' }}
                      >
                        Model ID（模型名称）
                      </label>
                      <input
                        type="text"
                        value={s.model}
                        onChange={(e) =>
                          setSlots((prev) => ({
                            ...prev,
                            [slotId]: { ...prev[slotId], model: e.target.value },
                          }))
                        }
                        placeholder={defaultModelForSlot(
                          s.useShared ? shared.protocol : s.protocol,
                          slotId
                        )}
                        className="w-full h-8 px-2.5 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                        style={{
                          borderColor: 'var(--app-border-strong)',
                          backgroundColor: 'var(--app-surface)',
                          color: 'var(--app-ink)',
                        }}
                      />
                    </div>

                    {slotId === 'render' &&
                      (s.useShared ? shared.protocol : s.protocol) === 'openai' && (
                        <div>
                          <label
                            className="block font-mono text-[10px] tracking-[0.1em] uppercase mb-1"
                            style={{ color: 'var(--app-ink-muted)' }}
                          >
                            OpenAI 生图接口模式
                          </label>
                          <select
                            value={s.imageEndpointMode}
                            onChange={(e) =>
                              setSlots((prev) => ({
                                ...prev,
                                render: {
                                  ...prev.render,
                                  imageEndpointMode: e.target.value as RenderEndpointMode,
                                },
                              }))
                            }
                            className="w-full h-8 px-2.5 text-xs rounded-xs border outline-none focus:border-blue-600"
                            style={{
                              borderColor: 'var(--app-border-strong)',
                              backgroundColor: 'var(--app-surface)',
                              color: 'var(--app-ink)',
                            }}
                          >
                            <option value="auto">自动识别（推荐）</option>
                            <option value="images_api">标准 /images/edits & generations</option>
                            <option value="chat_completions">多模态 /chat/completions 生图</option>
                          </select>
                        </div>
                      )}
                  </div>

                  {/* Independent Override Fields */}
                  {!s.useShared && (
                    <div
                      className="mt-3 pt-3 border-t grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      <div>
                        <label
                          className="block font-mono text-[10px] tracking-[0.1em] uppercase mb-1"
                          style={{ color: 'var(--app-ink-muted)' }}
                        >
                          独立协议
                        </label>
                        <select
                          value={s.protocol}
                          onChange={(e) =>
                            setSlots((prev) => ({
                              ...prev,
                              [slotId]: {
                                ...prev[slotId],
                                protocol: e.target.value as ModelProtocol,
                              },
                            }))
                          }
                          className="w-full h-8 px-2 text-xs rounded-xs border outline-none focus:border-blue-600"
                          style={{
                            borderColor: 'var(--app-border-strong)',
                            backgroundColor: 'var(--app-surface)',
                            color: 'var(--app-ink)',
                          }}
                        >
                          <option value="gemini">Gemini 原生</option>
                          <option value="openai">OpenAI 兼容</option>
                        </select>
                      </div>

                      <div>
                        <label
                          className="block font-mono text-[10px] tracking-[0.1em] uppercase mb-1"
                          style={{ color: 'var(--app-ink-muted)' }}
                        >
                          独立 Base URL
                        </label>
                        <input
                          type="url"
                          value={s.baseUrl}
                          onChange={(e) =>
                            setSlots((prev) => ({
                              ...prev,
                              [slotId]: { ...prev[slotId], baseUrl: e.target.value },
                            }))
                          }
                          placeholder="留空同默认协议地址"
                          className="w-full h-8 px-2.5 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                          style={{
                            borderColor: 'var(--app-border-strong)',
                            backgroundColor: 'var(--app-surface)',
                            color: 'var(--app-ink)',
                          }}
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label
                            className="font-mono text-[10px] tracking-[0.1em] uppercase"
                            style={{ color: 'var(--app-ink-muted)' }}
                          >
                            独立 API Key
                          </label>
                          {s.hasSavedKey && !s.clearApiKey && (
                            <button
                              type="button"
                              onClick={() =>
                                setSlots((prev) => ({
                                  ...prev,
                                  [slotId]: {
                                    ...prev[slotId],
                                    apiKeyInput: '',
                                    clearApiKey: true,
                                  },
                                }))
                              }
                              className="text-[10px] text-red-500 hover:underline cursor-pointer"
                            >
                              清空
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          autoComplete="off"
                          value={s.apiKeyInput}
                          onChange={(e) =>
                            setSlots((prev) => ({
                              ...prev,
                              [slotId]: {
                                ...prev[slotId],
                                apiKeyInput: e.target.value,
                                clearApiKey: false,
                              },
                            }))
                          }
                          placeholder={
                            s.clearApiKey
                              ? '将清空'
                              : s.hasSavedKey
                                ? `已存 ${s.apiKeyHint}`
                                : '留空则同协议继承'
                          }
                          className="w-full h-8 px-2.5 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                          style={{
                            borderColor: 'var(--app-border-strong)',
                            backgroundColor: 'var(--app-surface)',
                            color: 'var(--app-ink)',
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Connectivity Test Feedback */}
                  {testRes && (
                    <div
                      className={`mt-2.5 px-2.5 py-1.5 rounded-xs border text-[11px] flex items-center justify-between gap-2 ${
                        testRes.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600'
                          : 'border-red-500/30 bg-red-500/10 text-red-500'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 min-w-0 truncate">
                        {testRes.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">{testRes.message}</span>
                      </span>
                      {testRes.latencyMs > 0 && (
                        <span className="font-mono text-[10px] tabular-nums shrink-0">
                          {testRes.latencyMs} ms
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer Action Bar */}
        <div
          className="px-5 py-3 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--app-border)', backgroundColor: 'var(--app-surface)' }}
        >
          <div className="text-xs text-red-500 truncate">{saveError || ''}</div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-8 px-3.5 rounded-xs border text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--app-border-strong)',
                color: 'var(--app-ink-secondary)',
              }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-8 px-4 rounded-xs bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              加密保存配置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
