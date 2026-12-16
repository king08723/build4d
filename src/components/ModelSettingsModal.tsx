import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CopyCheck,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  ADVANCED_SLOT_META,
  type AdvancedModelSlotId,
  MODEL_SLOT_META,
  MODEL_VENDOR_PRESETS,
  type CoreModelSlotId,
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
import type { ImageProviderCapabilities } from '../shared/providerCapabilities';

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
  capabilityOverrides?: Partial<ImageProviderCapabilities>;
}

interface AdvancedSlotDraft extends SlotDraft {
  enabled: boolean;
}

function buildDraftFromPublic(cfg: PublicUserModelConfig): {
  shared: SharedDraft;
  slots: Record<CoreModelSlotId, SlotDraft>;
  advancedSlots: Record<AdvancedModelSlotId, AdvancedSlotDraft>;
} {
  const mkAdv = (slot: AdvancedModelSlotId, fallback: CoreModelSlotId): AdvancedSlotDraft => {
    const raw = cfg.advancedSlots?.[slot];
    return {
      enabled: Boolean(raw?.enabled),
      useShared: raw?.useShared !== false,
      protocol: raw?.protocol || cfg.shared.protocol,
      baseUrl: raw?.baseUrl || '',
      model: raw?.model || defaultModelForSlot(raw?.protocol || cfg.shared.protocol, fallback),
      apiKeyInput: '',
      clearApiKey: false,
      hasSavedKey: Boolean(raw?.hasApiKey),
      apiKeyHint: raw?.apiKeyHint || '',
      imageEndpointMode: raw?.imageEndpointMode || 'auto',
      capabilityOverrides: raw?.capabilityOverrides,
    };
  };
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
        capabilityOverrides: cfg.slots.render.capabilityOverrides,
      },
    },
    advancedSlots: {
      purifier: mkAdv('purifier', 'render'),
      floorplan_render: mkAdv('floorplan_render', 'render'),
      qa_vision: mkAdv('qa_vision', 'vision'),
      vision_fast: mkAdv('vision_fast', 'vision'),
    },
  };
}

function normalizeUrlForMatch(raw: string): string {
  return raw.trim().replace(/\/+$/, '').toLowerCase();
}

function detectMatchedPresetId(protocol: ModelProtocol, baseUrl: string): string | null {
  const normUrl = normalizeUrlForMatch(baseUrl);
  if (normUrl) {
    const exact = MODEL_VENDOR_PRESETS.find(
      (p) => p.protocol === protocol && normalizeUrlForMatch(p.baseUrl) === normUrl
    );
    if (exact) return exact.id;
  }
  if (protocol === 'gemini' && !normUrl) {
    return 'gemini_official';
  }
  if (protocol === 'openai' && !normUrl) {
    return 'openai_relay';
  }
  return null;
}

function serializeDraftSnapshot(
  shared: SharedDraft,
  slots: Record<CoreModelSlotId, SlotDraft>,
  advancedSlots: Record<AdvancedModelSlotId, AdvancedSlotDraft>
): string {
  return JSON.stringify({
    shared: {
      protocol: shared.protocol,
      baseUrl: shared.baseUrl.trim(),
      apiKeyInput: shared.apiKeyInput.trim(),
      clearApiKey: shared.clearApiKey,
    },
    slots: Object.fromEntries(
      (['vision', 'planning', 'render'] as const).map((k) => [
        k,
        {
          useShared: slots[k].useShared,
          protocol: slots[k].protocol,
          baseUrl: slots[k].baseUrl.trim(),
          model: slots[k].model.trim(),
          apiKeyInput: slots[k].apiKeyInput.trim(),
          clearApiKey: slots[k].clearApiKey,
          imageEndpointMode: slots[k].imageEndpointMode,
          capabilityOverrides: slots[k].capabilityOverrides || null,
        },
      ])
    ),
    advancedSlots: Object.fromEntries(
      ADVANCED_SLOT_META.map((m) => {
        const a = advancedSlots[m.id];
        return [
          m.id,
          {
            enabled: a.enabled,
            useShared: a.useShared,
            protocol: a.protocol,
            baseUrl: a.baseUrl.trim(),
            model: a.model.trim(),
            apiKeyInput: a.apiKeyInput.trim(),
            clearApiKey: a.clearApiKey,
            imageEndpointMode: a.imageEndpointMode,
            capabilityOverrides: a.capabilityOverrides || null,
          },
        ];
      })
    ),
  });
}

function resolveEffectivePreview(
  shared: SharedDraft,
  slot: SlotDraft,
  slotId: ModelSlotId
): {
  protocol: ModelProtocol;
  baseUrlLabel: string;
  modelLabel: string;
  keyLabel: string;
  missingKey: boolean;
} {
  const protocol = slot.useShared ? shared.protocol : slot.protocol;
  const rawBaseUrl = slot.useShared
    ? shared.baseUrl.trim()
    : slot.baseUrl.trim() || (slot.protocol === shared.protocol ? shared.baseUrl.trim() : '');
  const baseUrlLabel =
    rawBaseUrl ||
    (protocol === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1');
  const modelLabel = slot.model.trim() || defaultModelForSlot(protocol, slotId);

  let keyLabel = '未配置密钥';
  let missingKey = true;

  if (slot.useShared) {
    if (shared.apiKeyInput.trim()) {
      keyLabel = '新输入默认密钥（待保存）';
      missingKey = false;
    } else if (shared.hasSavedKey && !shared.clearApiKey) {
      keyLabel = `默认密钥 ${shared.apiKeyHint}`;
      missingKey = false;
    }
  } else {
    if (slot.apiKeyInput.trim()) {
      keyLabel = '新输入独立密钥（待保存）';
      missingKey = false;
    } else if (slot.hasSavedKey && !slot.clearApiKey) {
      keyLabel = `独立密钥 ${slot.apiKeyHint}`;
      missingKey = false;
    } else if (slot.protocol === shared.protocol) {
      if (shared.apiKeyInput.trim()) {
        keyLabel = '继承新输入默认密钥（待保存）';
        missingKey = false;
      } else if (shared.hasSavedKey && !shared.clearApiKey) {
        keyLabel = `继承默认密钥 ${shared.apiKeyHint}`;
        missingKey = false;
      }
    }
  }

  return { protocol, baseUrlLabel, modelLabel, keyLabel, missingKey };
}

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
  const [slots, setSlots] = useState<Record<CoreModelSlotId, SlotDraft>>(initial.slots);
  const [advancedSlots, setAdvancedSlots] = useState<Record<AdvancedModelSlotId, AdvancedSlotDraft>>(
    initial.advancedSlots
  );
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [activePresetId, setActivePresetId] = useState<string | null>(() =>
    detectMatchedPresetId(initial.shared.protocol, initial.shared.baseUrl)
  );
  const [pendingPreset, setPendingPreset] = useState<ModelVendorPreset | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [baselineSnapshot, setBaselineSnapshot] = useState<string>(() =>
    serializeDraftSnapshot(initial.shared, initial.slots, initial.advancedSlots)
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testingSlot, setTestingSlot] = useState<ModelSlotId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<ModelSlotId, TestModelConnectionResult>>
  >({});

  const currentSnapshot = useMemo(
    () => serializeDraftSnapshot(shared, slots, advancedSlots),
    [shared, slots, advancedSlots]
  );
  const isDirty = currentSnapshot !== baselineSnapshot;

  useEffect(() => {
    if (!open) return;
    const next = buildDraftFromPublic(config || createDefaultPublicUserModelConfig());
    setShared(next.shared);
    setSlots(next.slots);
    setAdvancedSlots(next.advancedSlots);
    setBaselineSnapshot(serializeDraftSnapshot(next.shared, next.slots, next.advancedSlots));
    setAdvancedOpen(
      Boolean(
        highlightSlot === 'purifier' ||
          highlightSlot === 'floorplan_render' ||
          highlightSlot === 'qa_vision' ||
          ADVANCED_SLOT_META.some((m) => next.advancedSlots[m.id]?.enabled)
      )
    );
    setActivePresetId(detectMatchedPresetId(next.shared.protocol, next.shared.baseUrl));
    setPendingPreset(null);
    setConfirmDiscardOpen(false);
    setSaveError(null);
    setTestResults({});
  }, [open, config, highlightSlot]);

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        if (confirmDiscardOpen) {
          setConfirmDiscardOpen(false);
        } else if (isDirty) {
          setConfirmDiscardOpen(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, isDirty, confirmDiscardOpen, onClose]);

  if (!open) return null;

  const commitPreset = (preset: ModelVendorPreset, mode: 'all' | 'shared_only') => {
    setActivePresetId(preset.id);
    setPendingPreset(null);
    setConfirmDiscardOpen(false);
    setTestResults({});
    setShared((prev) => ({
      ...prev,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
    }));
    if (mode === 'shared_only') {
      onNotify?.(`已将默认协议与地址更新为「${preset.label}」（草稿待保存）`);
      return;
    }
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
    setAdvancedSlots((prev) => ({
      ...prev,
      purifier: {
        ...prev.purifier,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.render,
      },
      floorplan_render: {
        ...prev.floorplan_render,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.render,
      },
      qa_vision: {
        ...prev.qa_vision,
        useShared: true,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        model: preset.models.vision,
      },
      ...(preset.fastVisionModel
        ? {
            vision_fast: {
              ...prev.vision_fast,
              protocol: preset.protocol,
              baseUrl: preset.baseUrl,
              model: preset.fastVisionModel,
            },
          }
        : {}),
    }));
    onNotify?.(`已填充「${preset.label}」推荐模型至草稿，请点击右下角「加密保存配置」生效`);
  };

  const handlePresetClick = (preset: ModelVendorPreset) => {
    const hasCustomSetup =
      shared.hasSavedKey ||
      Object.values(slots).some((s) => !s.useShared) ||
      ADVANCED_SLOT_META.some((m) => advancedSlots[m.id]?.enabled);
    if (hasCustomSetup) {
      setPendingPreset(preset);
      return;
    }
    commitPreset(preset, 'all');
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
    onNotify?.('已将左侧默认协议与地址同步至右侧草稿（请点击右下角「加密保存配置」生效）');
  };

  const handleTestSlot = async (slotId: ModelSlotId) => {
    const s: SlotDraft =
      slotId === 'vision' || slotId === 'planning' || slotId === 'render'
        ? slots[slotId]
        : advancedSlots[slotId];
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
          ...(slotId === 'render' || slotId === 'purifier' || slotId === 'floorplan_render'
            ? { imageEndpointMode: s.imageEndpointMode }
            : {}),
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
            ...(slots.render.capabilityOverrides
              ? { capabilityOverrides: slots.render.capabilityOverrides }
              : {}),
            ...(slots.render.apiKeyInput.trim() ? { apiKey: slots.render.apiKeyInput.trim() } : {}),
            ...(slots.render.clearApiKey ? { clearApiKey: true } : {}),
          },
        },
        advancedSlots: {
          purifier: {
            enabled: advancedSlots.purifier.enabled,
            useShared: advancedSlots.purifier.useShared,
            protocol: advancedSlots.purifier.protocol,
            baseUrl: advancedSlots.purifier.baseUrl.trim(),
            model: advancedSlots.purifier.model.trim(),
            imageEndpointMode: advancedSlots.purifier.imageEndpointMode,
            ...(advancedSlots.purifier.capabilityOverrides
              ? { capabilityOverrides: advancedSlots.purifier.capabilityOverrides }
              : {}),
            ...(advancedSlots.purifier.apiKeyInput.trim()
              ? { apiKey: advancedSlots.purifier.apiKeyInput.trim() }
              : {}),
            ...(advancedSlots.purifier.clearApiKey ? { clearApiKey: true } : {}),
          },
          floorplan_render: {
            enabled: advancedSlots.floorplan_render.enabled,
            useShared: advancedSlots.floorplan_render.useShared,
            protocol: advancedSlots.floorplan_render.protocol,
            baseUrl: advancedSlots.floorplan_render.baseUrl.trim(),
            model: advancedSlots.floorplan_render.model.trim(),
            imageEndpointMode: advancedSlots.floorplan_render.imageEndpointMode,
            ...(advancedSlots.floorplan_render.capabilityOverrides
              ? { capabilityOverrides: advancedSlots.floorplan_render.capabilityOverrides }
              : {}),
            ...(advancedSlots.floorplan_render.apiKeyInput.trim()
              ? { apiKey: advancedSlots.floorplan_render.apiKeyInput.trim() }
              : {}),
            ...(advancedSlots.floorplan_render.clearApiKey ? { clearApiKey: true } : {}),
          },
          qa_vision: {
            enabled: advancedSlots.qa_vision.enabled,
            useShared: advancedSlots.qa_vision.useShared,
            protocol: advancedSlots.qa_vision.protocol,
            baseUrl: advancedSlots.qa_vision.baseUrl.trim(),
            model: advancedSlots.qa_vision.model.trim(),
            ...(advancedSlots.qa_vision.apiKeyInput.trim()
              ? { apiKey: advancedSlots.qa_vision.apiKeyInput.trim() }
              : {}),
            ...(advancedSlots.qa_vision.clearApiKey ? { clearApiKey: true } : {}),
          },
          vision_fast: {
            enabled: advancedSlots.vision_fast.enabled,
            useShared: advancedSlots.vision_fast.useShared,
            protocol: advancedSlots.vision_fast.protocol,
            baseUrl: advancedSlots.vision_fast.baseUrl.trim(),
            model: advancedSlots.vision_fast.model.trim(),
            ...(advancedSlots.vision_fast.apiKeyInput.trim()
              ? { apiKey: advancedSlots.vision_fast.apiKeyInput.trim() }
              : {}),
            ...(advancedSlots.vision_fast.clearApiKey ? { clearApiKey: true } : {}),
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
        if (e.target === e.currentTarget) requestClose();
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
        {/* Header */}
        <div
          className="px-5 py-3 border-b flex items-center justify-between gap-4 shrink-0"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="font-editorial text-base font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
              模型设置
            </h2>
            {activePreset && (
              <span className="px-2 py-0.5 rounded-xs border border-emerald-500/35 bg-emerald-500/10 text-emerald-700 text-[10px] font-medium shrink-0">
                当前：{activePreset.label}
              </span>
            )}
            {isDirty && (
              <span className="px-2 py-0.5 rounded-xs border border-amber-500/40 bg-amber-500/10 text-amber-600 text-[10px] font-medium shrink-0">
                有未保存修改
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={requestClose}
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
              className="text-[11px] font-medium"
              style={{ color: 'var(--app-ink-muted)' }}
            >
              厂商预设
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {MODEL_VENDOR_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handlePresetClick(preset)}
                  className={`px-2.5 py-2 rounded-xs border text-left transition-all cursor-pointer ${
                    selected ? 'border-blue-600 ring-1 ring-blue-600/30 bg-blue-50/40' : 'hover:border-blue-500/50'
                  }`}
                  style={{
                    borderColor: selected ? undefined : 'var(--app-border)',
                    backgroundColor: selected ? undefined : 'var(--app-surface)',
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
                      {preset.label}
                    </span>
                    {selected && (
                      <span className="text-[9px] font-medium text-blue-600 shrink-0">使用中</span>
                    )}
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

          {pendingPreset && (
            <div className="mt-2.5 px-3 py-2 rounded-xs border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-amber-700">
                即将套用预设「<strong>{pendingPreset.label}</strong>」：请选择是否覆盖您现有的各槽位模型配置
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => commitPreset(pendingPreset, 'shared_only')}
                  className="h-6 px-2.5 rounded-xs border border-amber-600/40 bg-white text-amber-800 hover:bg-amber-50 font-medium cursor-pointer"
                >
                  仅更新默认地址（保留各槽位模型）
                </button>
                <button
                  type="button"
                  onClick={() => commitPreset(pendingPreset, 'all')}
                  className="h-6 px-2.5 rounded-xs bg-blue-600 hover:bg-blue-700 text-white font-medium cursor-pointer"
                >
                  覆盖全部槽位为推荐模型
                </button>
                <button
                  type="button"
                  onClick={() => setPendingPreset(null)}
                  className="h-6 px-2 rounded-xs border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  取消
                </button>
              </div>
            </div>
          )}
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
                <span className="text-xs font-semibold" style={{ color: 'var(--app-ink)' }}>
                  默认接口配置
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[10px] font-mono"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  <ShieldCheck className="w-3 h-3 text-emerald-600" />
                  加密存储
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
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setShared((prev) => ({ ...prev, baseUrl: nextUrl }));
                    setActivePresetId(detectMatchedPresetId(shared.protocol, nextUrl));
                  }}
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
                同步到全部槽位
              </button>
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
              const preview = resolveEffectivePreview(shared, s, slotId);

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
                      <h3 className="text-xs font-semibold" style={{ color: 'var(--app-ink)' }}>
                        {meta.title}
                      </h3>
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

                  {/* Effective Routing Preview */}
                  <div
                    className="mt-2 px-2 py-1 rounded-xs text-[10px] font-mono flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--app-surface)',
                      color: 'var(--app-ink-muted)',
                    }}
                  >
                    <span className="truncate">
                      生效：<strong style={{ color: 'var(--app-ink)' }}>{preview.modelLabel}</strong>
                      {!s.useShared ? ` · ${preview.baseUrlLabel}` : ''}
                    </span>
                    <span className={preview.missingKey ? 'text-amber-600 shrink-0' : 'text-emerald-600 shrink-0'}>
                      {preview.keyLabel}
                    </span>
                  </div>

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

            {/* Collapsible Advanced Slot Overrides */}
            <div
              className="rounded-xs border overflow-hidden"
              style={{
                borderColor: 'var(--app-border-strong)',
                backgroundColor: 'var(--app-surface-subtle)',
              }}
            >
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="w-full px-4 py-2.5 flex items-center justify-between text-left cursor-pointer hover:opacity-85"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--app-ink)' }}>
                  {advancedOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  高级：按阶段单独指定模型（可选）
                </div>
                <span className="font-mono text-[10px] text-blue-600 shrink-0">
                  {ADVANCED_SLOT_META.filter((m) => advancedSlots[m.id]?.enabled).length}/{ADVANCED_SLOT_META.length} 已单独指定
                </span>
              </button>

              {advancedOpen && (
                <div className="p-3 space-y-2 border-t" style={{ borderColor: 'var(--app-border)' }}>
                  {ADVANCED_SLOT_META.map((advMeta) => {
                    const adv = advancedSlots[advMeta.id];
                    const testRes = testResults[advMeta.id];
                    const isTesting = testingSlot === advMeta.id;
                    const effPreview = adv.enabled
                      ? resolveEffectivePreview(shared, adv, advMeta.id)
                      : resolveEffectivePreview(shared, slots[advMeta.fallback], advMeta.fallback);

                    return (
                      <div
                        key={advMeta.id}
                        className="p-3 rounded-xs border space-y-2"
                        style={{
                          borderColor: 'var(--app-border)',
                          backgroundColor: 'var(--app-surface)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate" style={{ color: 'var(--app-ink)' }}>
                              {advMeta.title}
                            </div>
                            <div className="text-[10px] font-mono mt-0.5 truncate" style={{ color: 'var(--app-ink-muted)' }}>
                              {adv.enabled ? '独立模型：' : `${advMeta.subtitle} → `}
                              <strong style={{ color: 'var(--app-ink)' }}>{effPreview.modelLabel}</strong>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={adv.enabled}
                                onChange={(e) =>
                                  setAdvancedSlots((prev) => ({
                                    ...prev,
                                    [advMeta.id]: { ...prev[advMeta.id], enabled: e.target.checked },
                                  }))
                                }
                                className="accent-blue-600"
                              />
                              独立模型
                            </label>
                            {adv.enabled && (
                              <button
                                type="button"
                                disabled={isTesting}
                                onClick={() => void handleTestSlot(advMeta.id)}
                                className="h-6 px-2 rounded-xs border border-blue-600/40 bg-blue-600/10 text-blue-600 text-[10px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {isTesting ? '测试中...' : '测试'}
                              </button>
                            )}
                          </div>
                        </div>

                        {adv.enabled && (
                          <div className="pt-2 border-t grid grid-cols-1 sm:grid-cols-2 gap-2" style={{ borderColor: 'var(--app-border)' }}>
                            <input
                              type="text"
                              value={adv.model}
                              onChange={(e) =>
                                setAdvancedSlots((prev) => ({
                                  ...prev,
                                  [advMeta.id]: { ...prev[advMeta.id], model: e.target.value },
                                }))
                              }
                              placeholder="Model ID"
                              className="h-7 px-2 text-xs font-mono rounded-xs border outline-none focus:border-blue-600"
                              style={{
                                borderColor: 'var(--app-border-strong)',
                                backgroundColor: 'var(--app-surface-subtle)',
                                color: 'var(--app-ink)',
                              }}
                            />
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setAdvancedSlots((prev) => ({
                                    ...prev,
                                    [advMeta.id]: {
                                      ...prev[advMeta.id],
                                      useShared: !prev[advMeta.id].useShared,
                                    },
                                  }))
                                }
                                className="h-7 px-2 rounded-xs border text-[10px] cursor-pointer"
                                style={{
                                  borderColor: 'var(--app-border-strong)',
                                  color: adv.useShared ? 'var(--app-ink-secondary)' : '#2563EB',
                                }}
                              >
                                {adv.useShared ? '继承默认地址' : '独立地址/密钥'}
                              </button>
                              {!adv.useShared && (
                                <select
                                  value={adv.protocol}
                                  onChange={(e) =>
                                    setAdvancedSlots((prev) => ({
                                      ...prev,
                                      [advMeta.id]: {
                                        ...prev[advMeta.id],
                                        protocol: e.target.value as ModelProtocol,
                                      },
                                    }))
                                  }
                                  className="h-7 px-1.5 text-[10px] rounded-xs border"
                                  style={{
                                    borderColor: 'var(--app-border-strong)',
                                    backgroundColor: 'var(--app-surface-subtle)',
                                  }}
                                >
                                  <option value="gemini">Gemini</option>
                                  <option value="openai">OpenAI</option>
                                </select>
                              )}
                            </div>

                            {!adv.useShared && (
                              <>
                                <input
                                  type="url"
                                  value={adv.baseUrl}
                                  onChange={(e) =>
                                    setAdvancedSlots((prev) => ({
                                      ...prev,
                                      [advMeta.id]: { ...prev[advMeta.id], baseUrl: e.target.value },
                                    }))
                                  }
                                  placeholder="独立 Base URL"
                                  className="h-7 px-2 text-[11px] font-mono rounded-xs border"
                                  style={{
                                    borderColor: 'var(--app-border-strong)',
                                    backgroundColor: 'var(--app-surface-subtle)',
                                  }}
                                />
                                <input
                                  type="password"
                                  value={adv.apiKeyInput}
                                  onChange={(e) =>
                                    setAdvancedSlots((prev) => ({
                                      ...prev,
                                      [advMeta.id]: {
                                        ...prev[advMeta.id],
                                        apiKeyInput: e.target.value,
                                        clearApiKey: false,
                                      },
                                    }))
                                  }
                                  placeholder={adv.hasSavedKey ? `已存 ${adv.apiKeyHint}` : '独立 API Key'}
                                  className="h-7 px-2 text-[11px] font-mono rounded-xs border"
                                  style={{
                                    borderColor: 'var(--app-border-strong)',
                                    backgroundColor: 'var(--app-surface-subtle)',
                                  }}
                                />
                              </>
                            )}
                          </div>
                        )}

                        {testRes && (
                          <div
                            className={`px-2 py-1 rounded-xs border text-[10px] ${
                              testRes.ok
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600'
                                : 'border-red-500/30 bg-red-500/10 text-red-500'
                            }`}
                          >
                            {testRes.message}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer Action Bar */}
        <div
          className="px-5 py-3 border-t flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--app-border)', backgroundColor: 'var(--app-surface)' }}
        >
          <div className="text-xs min-w-0 flex-1">
            {saveError ? (
              <span className="text-red-500">{saveError}</span>
            ) : confirmDiscardOpen ? (
              <span className="text-amber-700 font-medium">
                当前有未保存的配置修改，关闭将丢失这些改动。确定放弃吗？
              </span>
            ) : isDirty ? (
              <span className="text-amber-600">
                检测到未保存修改：测试连通与预设填充仅作用于草稿，请点击「加密保存配置」使其生效。
              </span>
            ) : (
              <span style={{ color: 'var(--app-ink-muted)' }}>当前配置与云端已同步</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {confirmDiscardOpen ? (
              <>
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(false)}
                  className="h-8 px-3 rounded-xs border text-xs font-medium cursor-pointer"
                  style={{
                    borderColor: 'var(--app-border-strong)',
                    color: 'var(--app-ink)',
                  }}
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscardOpen(false);
                    onClose();
                  }}
                  className="h-8 px-3 rounded-xs border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-600 text-xs font-medium cursor-pointer"
                >
                  放弃更改并关闭
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={saving}
                  onClick={requestClose}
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
                  className={`h-8 px-4 rounded-xs text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors ${
                    isDirty
                      ? 'bg-blue-600 hover:bg-blue-700 ring-2 ring-blue-600/25'
                      : 'bg-blue-600/85 hover:bg-blue-700'
                  }`}
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {isDirty ? '加密保存配置 *' : '加密保存配置'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
