import React, { useEffect, useState } from 'react';
import { ArrowRight, KeyRound, Loader2, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { AuthUser } from '../shared/modelConfig';

export interface AuthSuccessPayload {
  user: AuthUser;
  inviteRequired: boolean;
  storageUsedBytes: number;
  storageQuotaBytes: number;
}

interface AuthModalProps {
  open: boolean;
  inviteRequired: boolean;
  initialMode?: 'login' | 'register';
  reasonHint?: string | null;
  onClose: () => void;
  onSuccess: (payload: AuthSuccessPayload) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  inviteRequired,
  initialMode = 'login',
  reasonHint,
  onClose,
  onSuccess,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setError(null);
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('请填写邮箱与密码');
      return;
    }
    if (mode === 'register' && password.length < 6) {
      setError('密码至少需要 6 位字符');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          mode === 'login'
            ? { email: trimmedEmail, password }
            : { email: trimmedEmail, password, name: name.trim(), inviteCode: inviteCode.trim() }
        ),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AuthSuccessPayload> & {
        error?: string;
      };
      if (!res.ok || !data.user) {
        throw new Error(data.error || (mode === 'login' ? '登录失败' : '注册失败'));
      }
      onSuccess({
        user: data.user,
        inviteRequired: Boolean(data.inviteRequired),
        storageUsedBytes: Number(data.storageUsedBytes) || 0,
        storageQuotaBytes: Number(data.storageQuotaBytes) || 500 * 1024 * 1024,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '认证请求失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="图构 CAD 账号认证"
        className="atelier-enter relative w-full max-w-[740px] rounded-sm border overflow-hidden grid grid-cols-1 md:grid-cols-[38%_62%]"
        style={{
          backgroundColor: 'var(--app-surface)',
          borderColor: 'var(--app-border-strong)',
          boxShadow: '0 28px 70px -24px rgba(15, 23, 42, 0.45)',
        }}
      >
        {/* Corner Registration Marks */}
        <span className="pointer-events-none absolute top-2 left-2 w-2.5 h-2.5 border-t border-l border-blue-600/50 z-10" />
        <span className="pointer-events-none absolute top-2 right-2 w-2.5 h-2.5 border-t border-r border-blue-600/50 z-10" />
        <span className="pointer-events-none absolute bottom-2 left-2 w-2.5 h-2.5 border-b border-l border-blue-600/50 z-10" />
        <span className="pointer-events-none absolute bottom-2 right-2 w-2.5 h-2.5 border-b border-r border-blue-600/50 z-10" />

        {/* Left Title-Block Column (38%) */}
        <div
          className="relative p-6 flex flex-col justify-between border-b md:border-b-0 md:border-r render-atelier-grid"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div>
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] tracking-[0.18em] uppercase text-blue-600">
                AUTH · 01
              </span>
              <span
                className="font-mono text-[10px] px-1.5 py-0.5 border rounded-xs"
                style={{
                  borderColor: 'var(--app-border-strong)',
                  color: 'var(--app-ink-muted)',
                  backgroundColor: 'var(--app-surface)',
                }}
              >
                BYOK STUDIO
              </span>
            </div>

            <h2
              className="mt-5 font-editorial text-xl font-semibold tracking-tight leading-snug"
              style={{ color: 'var(--app-ink)' }}
            >
              图构 CAD 云端工作站
            </h2>
            <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--app-ink-muted)' }}>
              登录后可加密托管您的个人大模型密钥，自动云端存档全部户型 BIM 工程与 2K 装修效果图版本。
            </p>
          </div>

          <div className="mt-6 space-y-2.5 pt-4 border-t" style={{ borderColor: 'var(--app-border)' }}>
            <div className="flex items-start gap-2 text-[11px]" style={{ color: 'var(--app-ink-secondary)' }}>
              <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
              <span>API Key 采用 AES-256-GCM 服务端加密落库，永不回传明文</span>
            </div>
            <div className="flex items-start gap-2 text-[11px]" style={{ color: 'var(--app-ink-secondary)' }}>
              <KeyRound className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
              <span>支持 Gemini 原生与 OpenAI 兼容双协议及 3 槽位独立路由</span>
            </div>
            <div className="flex items-start gap-2 text-[11px]" style={{ color: 'var(--app-ink-secondary)' }}>
              <Sparkles className="w-3.5 h-3.5 text-blue-600 shrink-0 mt-0.5" />
              <span>云端多工程切换、1500ms 自动防抖同步与 2K 效果图持久存档</span>
            </div>
          </div>
        </div>

        {/* Right Form Column (62%) */}
        <div className="p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3">
              <div
                className="inline-flex p-0.5 rounded-xs border"
                style={{
                  borderColor: 'var(--app-border)',
                  backgroundColor: 'var(--app-surface-subtle)',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`px-3 py-1 text-xs font-medium rounded-xs transition-colors cursor-pointer ${
                    mode === 'login' ? 'bg-blue-600 text-white' : ''
                  }`}
                  style={mode === 'login' ? undefined : { color: 'var(--app-ink-muted)' }}
                >
                  账号登录
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                  }}
                  className={`px-3 py-1 text-xs font-medium rounded-xs transition-colors cursor-pointer ${
                    mode === 'register' ? 'bg-blue-600 text-white' : ''
                  }`}
                  style={mode === 'register' ? undefined : { color: 'var(--app-ink-muted)' }}
                >
                  注册新账号
                </button>
              </div>

              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                aria-label="关闭登录窗口"
                className="w-7 h-7 rounded-xs border flex items-center justify-center transition-colors cursor-pointer hover:bg-slate-100"
                style={{
                  borderColor: 'var(--app-border)',
                  color: 'var(--app-ink-muted)',
                }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {reasonHint && (
              <div className="mt-4 px-3 py-2 rounded-xs border border-blue-500/30 bg-blue-500/10 text-[11px] text-blue-600">
                {reasonHint}
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3.5">
              {mode === 'register' && (
                <div>
                  <label
                    className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1"
                    style={{ color: 'var(--app-ink-muted)' }}
                  >
                    设计师称呼（选填）
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：张工 / 林设计师"
                    className="w-full h-9 px-3 text-xs rounded-xs border outline-none focus:border-blue-600 transition-colors"
                    style={{
                      borderColor: 'var(--app-border-strong)',
                      backgroundColor: 'var(--app-surface-subtle)',
                      color: 'var(--app-ink)',
                    }}
                  />
                </div>
              )}

              <div>
                <label
                  className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  电子邮箱
                </label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@studio.com"
                  className="w-full h-9 px-3 text-xs rounded-xs border outline-none focus:border-blue-600 transition-colors"
                  style={{
                    borderColor: 'var(--app-border-strong)',
                    backgroundColor: 'var(--app-surface-subtle)',
                    color: 'var(--app-ink)',
                  }}
                />
              </div>

              <div>
                <label
                  className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1"
                  style={{ color: 'var(--app-ink-muted)' }}
                >
                  登录密码
                </label>
                <input
                  type="password"
                  required
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? '至少 6 位字符' : '输入账号密码'}
                  className="w-full h-9 px-3 text-xs rounded-xs border outline-none focus:border-blue-600 transition-colors"
                  style={{
                    borderColor: 'var(--app-border-strong)',
                    backgroundColor: 'var(--app-surface-subtle)',
                    color: 'var(--app-ink)',
                  }}
                />
              </div>

              {mode === 'register' && inviteRequired && (
                <div>
                  <label
                    className="block font-mono text-[10px] tracking-[0.12em] uppercase mb-1"
                    style={{ color: 'var(--app-ink-muted)' }}
                  >
                    注册邀请码
                  </label>
                  <input
                    type="text"
                    required
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="请输入管理员发放的邀请码"
                    className="w-full h-9 px-3 text-xs font-mono rounded-xs border outline-none focus:border-blue-600 transition-colors"
                    style={{
                      borderColor: 'var(--app-border-strong)',
                      backgroundColor: 'var(--app-surface-subtle)',
                      color: 'var(--app-ink)',
                    }}
                  />
                </div>
              )}

              {error && (
                <div className="px-3 py-2 rounded-xs border border-red-500/30 bg-red-500/10 text-xs text-red-500">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-9 mt-1 rounded-xs bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    正在验证...
                  </>
                ) : (
                  <>
                    {mode === 'login' ? '进入工作站' : '创建账号并进入'}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </form>
          </div>

          <p
            className="mt-5 pt-3 border-t text-[11px] font-mono"
            style={{ borderColor: 'var(--app-border)', color: 'var(--app-ink-faint)' }}
          >
            SESSION · HTTPONLY COOKIE · 30D
          </p>
        </div>
      </div>
    </div>
  );
};
