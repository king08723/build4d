import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eraser,
  Loader2,
  Paintbrush,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { INPAINT_QUICK_TAGS } from '../lib/renderPromptBuilder';
import { hasPaintedMask } from '../lib/inpaintMaskUtils';

interface NormalizedPoint {
  x: number;
  y: number;
}

interface BrushStroke {
  mode: 'brush' | 'eraser';
  /** Brush diameter normalized to canvas width (0..1). */
  radiusRatio: number;
  points: NormalizedPoint[];
}

export interface InpaintOverlayCanvasProps {
  imageDataUrl: string;
  slotLabel: string;
  isSubmitting: boolean;
  progressText: string | null;
  onCancel: () => void;
  onSubmit: (maskCanvas: HTMLCanvasElement, instruction: string) => void | Promise<void>;
}

const MASK_WIDTH = 1280;
const MASK_HEIGHT = 720;
const MIN_BRUSH_PX = 16;
const MAX_BRUSH_PX = 112;

function renderStrokesToCanvas(
  canvas: HTMLCanvasElement,
  strokes: BrushStroke[],
  color: string
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    ctx.save();
    ctx.globalCompositeOperation = stroke.mode === 'eraser' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const diameter = Math.max(2, stroke.radiusRatio * w);
    ctx.lineWidth = diameter;

    if (stroke.points.length === 1) {
      const p = stroke.points[0];
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, diameter / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x * w, stroke.points[0].y * h);
      for (let i = 1; i < stroke.points.length - 1; i++) {
        const curr = stroke.points[i];
        const next = stroke.points[i + 1];
        const midX = ((curr.x + next.x) / 2) * w;
        const midY = ((curr.y + next.y) / 2) * h;
        ctx.quadraticCurveTo(curr.x * w, curr.y * h, midX, midY);
      }
      const last = stroke.points[stroke.points.length - 1];
      ctx.lineTo(last.x * w, last.y * h);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export const InpaintOverlayCanvas: React.FC<InpaintOverlayCanvasProps> = ({
  imageDataUrl,
  slotLabel,
  isSubmitting,
  progressText,
  onCancel,
  onSubmit,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [tool, setTool] = useState<'brush' | 'eraser'>('brush');
  const [brushSizePx, setBrushSizePx] = useState<number>(48);
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [instruction, setInstruction] = useState<string>('');
  const [hasMaskPixels, setHasMaskPixels] = useState<boolean>(false);

  // Live cursor crosshair state
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const activeStrokeRef = useRef<BrushStroke | null>(null);
  const isDrawingRef = useRef<boolean>(false);

  // Initialize offscreen binary mask canvas once
  useEffect(() => {
    const offscreen = window.document.createElement('canvas');
    offscreen.width = MASK_WIDTH;
    offscreen.height = MASK_HEIGHT;
    maskCanvasRef.current = offscreen;
  }, []);

  // Redraw both display overlay and offscreen binary mask whenever strokes change
  const redrawAll = useCallback((strokeList: BrushStroke[]) => {
    const maskCanvas = maskCanvasRef.current;
    if (maskCanvas) {
      renderStrokesToCanvas(maskCanvas, strokeList, '#FFFFFF');
      setHasMaskPixels(hasPaintedMask(maskCanvas));
    }

    const displayCanvas = displayCanvasRef.current;
    if (displayCanvas) {
      const dCtx = displayCanvas.getContext('2d');
      if (dCtx && maskCanvas) {
        dCtx.clearRect(0, 0, displayCanvas.width, displayCanvas.height);
        // Tint mask with architectural cobalt drafting overlay
        dCtx.save();
        dCtx.drawImage(maskCanvas, 0, 0, displayCanvas.width, displayCanvas.height);
        dCtx.globalCompositeOperation = 'source-in';
        dCtx.fillStyle = 'rgba(37, 99, 235, 0.44)';
        dCtx.fillRect(0, 0, displayCanvas.width, displayCanvas.height);
        dCtx.restore();
      }
    }
  }, []);

  useEffect(() => {
    redrawAll(strokes);
  }, [strokes, redrawAll]);

  // Keyboard shortcuts: [ / ] brush size, Ctrl/Cmd+Z undo, Esc cancel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isSubmitting) return;
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !inInput) {
        e.preventDefault();
        setStrokes((prev) => prev.slice(0, -1));
        return;
      }

      if (!inInput && e.key === '[') {
        e.preventDefault();
        setBrushSizePx((s) => Math.max(MIN_BRUSH_PX, s - 8));
      } else if (!inInput && e.key === ']') {
        e.preventDefault();
        setBrushSizePx((s) => Math.min(MAX_BRUSH_PX, s + 8));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSubmitting, onCancel]);

  const getNormalizedPoint = (e: React.PointerEvent<HTMLDivElement>): NormalizedPoint | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isSubmitting || e.button !== 0) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const pt = getNormalizedPoint(e);
    if (!rect || !pt) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const stroke: BrushStroke = {
      mode: tool,
      radiusRatio: brushSizePx / Math.max(1, rect.width),
      points: [pt],
    };
    activeStrokeRef.current = stroke;
    redrawAll([...strokes, stroke]);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect) {
      setCursorPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }
    if (!isDrawingRef.current || !activeStrokeRef.current || isSubmitting) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    activeStrokeRef.current.points.push(pt);
    redrawAll([...strokes, activeStrokeRef.current]);
  };

  const finishStroke = () => {
    if (!isDrawingRef.current || !activeStrokeRef.current) return;
    const finished = activeStrokeRef.current;
    activeStrokeRef.current = null;
    isDrawingRef.current = false;
    setStrokes((prev) => [...prev, finished]);
  };

  const handleUndo = () => {
    if (isSubmitting) return;
    setStrokes((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    if (isSubmitting) return;
    setStrokes([]);
  };

  const handleTriggerSubmit = () => {
    if (isSubmitting || !hasMaskPixels || !instruction.trim() || !maskCanvasRef.current) return;
    void onSubmit(maskCanvasRef.current, instruction.trim());
  };

  const canSubmit = !isSubmitting && hasMaskPixels && instruction.trim().length > 0;

  return (
    <div className="w-full flex flex-col">
      {/* Compact Architectural Drafting Toolbar */}
      <div
        className="px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2.5"
        style={{
          backgroundColor: 'var(--render-surface-elevated)',
          borderColor: 'var(--render-border)',
        }}
      >
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-xs text-[10px] font-mono tracking-wider uppercase"
            style={{
              backgroundColor: 'var(--render-accent-soft)',
              color: 'var(--render-accent)',
            }}
          >
            局部精修模式
          </span>

          {/* Brush / Eraser Toggle */}
          <div
            className="inline-flex items-center p-0.5 rounded-xs border"
            style={{
              backgroundColor: 'var(--render-stage)',
              borderColor: 'var(--render-border)',
            }}
          >
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setTool('brush')}
              className="h-6 px-2 rounded-xs text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
              style={{
                backgroundColor: tool === 'brush' ? 'var(--render-surface)' : 'transparent',
                color: tool === 'brush' ? 'var(--render-accent)' : 'var(--render-muted)',
              }}
            >
              <Paintbrush className="w-3 h-3" />
              画笔
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setTool('eraser')}
              className="h-6 px-2 rounded-xs text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
              style={{
                backgroundColor: tool === 'eraser' ? 'var(--render-surface)' : 'transparent',
                color: tool === 'eraser' ? 'var(--render-ink)' : 'var(--render-muted)',
              }}
            >
              <Eraser className="w-3 h-3" />
              橡皮擦
            </button>
          </div>

          {/* Brush Diameter Slider */}
          <label className="flex items-center gap-2 text-[11px] ml-1" style={{ color: 'var(--render-ink-soft)' }}>
            <span>笔刷</span>
            <input
              type="range"
              min={MIN_BRUSH_PX}
              max={MAX_BRUSH_PX}
              step={2}
              disabled={isSubmitting}
              value={brushSizePx}
              onChange={(e) => setBrushSizePx(Number(e.target.value))}
              className="w-20 accent-[#2563EB] cursor-pointer"
              aria-label="调整画笔大小"
            />
            <span className="font-mono text-[10px] tabular-nums w-8" style={{ color: 'var(--render-muted)' }}>
              {brushSizePx}px
            </span>
          </label>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isSubmitting || strokes.length === 0}
            onClick={handleUndo}
            title="撤销上一笔 (Ctrl/Cmd+Z)"
            className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              borderColor: 'var(--render-border)',
              color: 'var(--render-ink-soft)',
            }}
          >
            <Undo2 className="w-3 h-3" />
            撤销
          </button>
          <button
            type="button"
            disabled={isSubmitting || strokes.length === 0}
            onClick={handleClear}
            title="清空涂抹选区"
            className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              borderColor: 'var(--render-border)',
              color: 'var(--render-ink-soft)',
            }}
          >
            <Trash2 className="w-3 h-3" />
            清空
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            title="退出局部重绘 (Esc)"
            className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40"
            style={{
              borderColor: 'var(--render-border-strong)',
              color: 'var(--render-ink)',
            }}
          >
            <X className="w-3 h-3" />
            退出
          </button>
        </div>
      </div>

      {/* 16:9 Interactive Painting Viewport */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
        onPointerLeave={() => {
          setCursorPos(null);
          finishStroke();
        }}
        className={`relative w-full aspect-video overflow-hidden select-none touch-none ${
          isSubmitting ? 'cursor-wait' : 'cursor-none'
        }`}
        style={{ backgroundColor: 'var(--render-stage)' }}
      >
        <img
          src={imageDataUrl}
          alt={`${slotLabel} 局部重绘底图`}
          draggable={false}
          className="w-full h-full object-cover pointer-events-none select-none"
        />

        {/* Visual Cobalt Mask Overlay Canvas */}
        <canvas
          ref={displayCanvasRef}
          width={MASK_WIDTH}
          height={MASK_HEIGHT}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        {/* Subtle Onboarding Hint before first stroke */}
        {!hasMaskPixels && !isSubmitting && (
          <div className="pointer-events-none absolute top-3.5 left-1/2 -translate-x-1/2 px-3 py-1 rounded-xs text-[11px] font-medium text-white bg-slate-900/75 backdrop-blur-xs">
            直接在画面上涂抹需要局部修改的区域（支持 [ / ] 调笔刷大小）
          </div>
        )}

        {/* Precision Following Brush Reticle */}
        {cursorPos && !isSubmitting && (
          <div
            className="pointer-events-none absolute z-20 rounded-full -translate-x-1/2 -translate-y-1/2 flex items-center justify-center"
            style={{
              left: `${cursorPos.x}px`,
              top: `${cursorPos.y}px`,
              width: `${brushSizePx}px`,
              height: `${brushSizePx}px`,
              border:
                tool === 'eraser'
                  ? '1.5px dashed rgba(255, 255, 255, 0.95)'
                  : '1.5px solid rgba(37, 99, 235, 0.95)',
              boxShadow: '0 0 0 1px rgba(15, 23, 42, 0.55), inset 0 0 0 1px rgba(255, 255, 255, 0.5)',
              backgroundColor:
                tool === 'eraser' ? 'rgba(255, 255, 255, 0.12)' : 'rgba(37, 99, 235, 0.14)',
            }}
          >
            <span className="w-1 h-1 rounded-full bg-white shadow" />
          </div>
        )}

        {/* Live Submitting Overlay */}
        {isSubmitting && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center justify-center p-5 text-center backdrop-blur-[2px]"
            style={{ backgroundColor: 'var(--render-overlay)', color: '#FFFFFF' }}
          >
            <Loader2
              className="w-6 h-6 animate-spin mb-3"
              style={{ color: 'var(--render-accent-glow)' }}
            />
            <div className="text-xs font-semibold tracking-wide mb-1">
              正在执行「{slotLabel}」局部重绘与羽化回贴
            </div>
            <div className="text-[11px] text-white/75 max-w-sm leading-relaxed">
              {progressText || '未涂抹区域像素已锁定，正在生成并融合选区内容...'}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Minimalist Instruction Dock */}
      <div
        className="px-4 py-3 border-t space-y-2.5"
        style={{
          backgroundColor: 'var(--render-surface)',
          borderColor: 'var(--render-border)',
        }}
      >
        {/* Quick Tags */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="text-[10px] font-mono uppercase tracking-wider mr-1"
            style={{ color: 'var(--render-muted)' }}
          >
            快捷指令
          </span>
          {INPAINT_QUICK_TAGS.map((tag) => (
            <button
              key={tag.id}
              type="button"
              disabled={isSubmitting}
              onClick={() => setInstruction(tag.template)}
              className="h-6 px-2.5 rounded-xs border text-[11px] transition-colors cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: 'var(--render-surface-elevated)',
                borderColor: 'var(--render-border)',
                color: 'var(--render-ink-soft)',
              }}
            >
              {tag.label}
            </button>
          ))}
        </div>

        {/* Instruction Input + Submit Action */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            disabled={isSubmitting}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
                e.preventDefault();
                handleTriggerSubmit();
              }
            }}
            placeholder="描述涂抹区域的修改要求，例如：把这组布艺沙发换成浅驼色真皮直排沙发"
            className="flex-1 h-9 px-3 rounded-xs border text-xs outline-none transition-colors"
            style={{
              backgroundColor: 'var(--render-surface-elevated)',
              borderColor: 'var(--render-border-strong)',
              color: 'var(--render-ink)',
            }}
          />
          <button
            type="button"
            disabled={!canSubmit}
            onClick={handleTriggerSubmit}
            className="h-9 px-4 rounded-xs text-xs font-semibold flex items-center gap-1.5 shrink-0 transition-opacity cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--render-accent)',
              color: 'var(--render-accent-ink)',
            }}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                精修中...
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                开始局部重绘
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InpaintOverlayCanvas;
