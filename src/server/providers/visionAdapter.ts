import { ThinkingLevel } from '@google/genai';
import {
  type VisionProviderCapabilities,
  resolveVisionCapabilities,
} from '../../shared/providerCapabilities';
import {
  ProviderLlmError,
  callWithRetry,
  createGeminiClient,
  normalizeOpenAiEndpointBase,
} from './imageGenAdapter';
import type {
  ResolvedSlotRuntime,
  TaggedImageInput,
  VisionAdapter,
  VisionJsonRequest,
} from './types';

export function extractJsonFromModelText(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenceMatch && fenceMatch[1]?.trim()) {
    const candidate = fenceMatch[1].trim();
    if (candidate.startsWith('{') || candidate.startsWith('[')) {
      text = candidate;
    }
  }

  const firstBrace = text.indexOf('{');
  if (firstBrace < 0) return text;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = firstBrace; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(firstBrace, i + 1);
      }
    }
  }

  return text.slice(firstBrace);
}

async function stitchSideBySideForSingleImageVision(
  images: TaggedImageInput[]
): Promise<{ stitched: TaggedImageInput; notice: string }> {
  if (images.length <= 1) {
    return { stitched: images[0], notice: '' };
  }
  try {
    const sharpMod = await import('sharp');
    const sharp = sharpMod.default;
    const leftBuf = await sharp(Buffer.from(images[0].base64, 'base64'))
      .resize(720, 720, { fit: 'contain', background: '#ffffff' })
      .png()
      .toBuffer();
    const rightBuf = await sharp(Buffer.from(images[1].base64, 'base64'))
      .resize(720, 720, { fit: 'contain', background: '#ffffff' })
      .png()
      .toBuffer();

    const combined = await sharp({
      create: {
        width: 1460,
        height: 740,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .composite([
        { input: leftBuf, left: 10, top: 10 },
        { input: rightBuf, left: 730, top: 10 },
      ])
      .jpeg({ quality: 90 })
      .toBuffer();

    return {
      stitched: { role: 'source', base64: combined.toString('base64'), mimeType: 'image/jpeg' },
      notice:
        '\n[SIDE-BY-SIDE COMPARISON NOTICE]: Left half of the image is Reference/Original; Right half is Generated/Target.',
    };
  } catch {
    return { stitched: images[images.length - 1], notice: '' };
  }
}

interface SseStreamResult {
  text: string;
  finishReason: string | null;
  reasoningChars: number;
  contentChars: number;
}

export async function readOpenAiSseStream(
  res: Response,
  progressLabel: string,
  onProgress?: (msg: string) => void
): Promise<SseStreamResult> {
  if (!res.body) {
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string | null }>;
    };
    const content = json.choices?.[0]?.message?.content || '';
    return {
      text: extractJsonFromModelText(content),
      finishReason: json.choices?.[0]?.finish_reason ?? null,
      reasoningChars: 0,
      contentChars: content.length,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let acc = '';
  let reasoningChars = 0;
  let finishReason: string | null = null;
  let lastProgressAt = 0;

  const reportProgress = (msg: string) => {
    const now = Date.now();
    if (now - lastProgressAt < 350) return;
    lastProgressAt = now;
    onProgress?.(msg);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{
            delta?: { content?: string; reasoning_content?: string };
            message?: { content?: string };
            finish_reason?: string | null;
          }>;
        };
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        const reasoningPiece = choice?.delta?.reasoning_content ?? '';
        if (reasoningPiece) {
          reasoningChars += reasoningPiece.length;
          if (!acc) {
            reportProgress(
              `${progressLabel}（深度思考中 ${(reasoningChars / 1024).toFixed(1)} KB）...`
            );
          }
        }
        const piece = choice?.delta?.content ?? choice?.message?.content ?? '';
        if (piece) {
          acc += piece;
          reportProgress(`${progressLabel}（已输出 ${(acc.length / 1024).toFixed(1)} KB）...`);
        }
      } catch {
        // Ignore partial SSE comments
      }
    }
  }

  return {
    text: extractJsonFromModelText(acc),
    finishReason,
    reasoningChars,
    contentChars: acc.length,
  };
}

export class UnifiedVisionAdapter implements VisionAdapter {
  readonly id = 'unified_vision';

  resolveCapabilities(runtime: ResolvedSlotRuntime): VisionProviderCapabilities {
    return resolveVisionCapabilities({ protocol: runtime.protocol, model: runtime.model });
  }

  async invokeRawStructuredJson(
    runtime: ResolvedSlotRuntime,
    req: VisionJsonRequest
  ): Promise<{
    rawText: string;
    latencyMs: number;
    finishReason?: string | null;
    reasoningChars?: number;
    contentChars?: number;
  }> {
    const startedAt = Date.now();
    const caps = this.resolveCapabilities(runtime);
    let images = req.images || [];
    let promptText = req.promptText;

    if (images.length > 1 && !caps.supportsMultiImage) {
      const stitched = await stitchSideBySideForSingleImageVision(images);
      images = [stitched.stitched];
      promptText = `${promptText}${stitched.notice}`;
    }

    if (runtime.protocol === 'gemini') {
      const ai = createGeminiClient(runtime);
      const contents =
        images.length > 0
          ? {
              parts: [
                ...images.map((img) => ({
                  inlineData: { mimeType: img.mimeType, data: img.base64 },
                })),
                { text: promptText },
              ],
            }
          : promptText;

      const thinkingLevel =
        req.thinkingMode === 'low' ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM;

      const runStream = async (withThinking: boolean): Promise<string> => {
        const stream = await ai.models.generateContentStream({
          model: runtime.model,
          contents,
          config: {
            ...(withThinking ? { thinkingConfig: { thinkingLevel } } : {}),
            responseMimeType: 'application/json',
            ...(req.geminiSchema ? { responseSchema: req.geminiSchema } : {}),
          },
        });

        let acc = '';
        for await (const chunk of stream) {
          if (chunk.text) {
            acc += chunk.text;
            req.onProgress?.(`${req.progressLabel}（${(acc.length / 1024).toFixed(1)} KB）...`);
          }
        }
        return extractJsonFromModelText(acc);
      };

      const rawText = await callWithRetry(async () => {
        const wantThinking = caps.supportsThinking && req.thinkingMode !== 'off';
        try {
          return await runStream(wantThinking);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (wantThinking && (msg.includes('thinking') || msg.includes('400'))) {
            return await runStream(false);
          }
          throw err;
        }
      });
      return { rawText, latencyMs: Date.now() - startedAt };
    }

    // OpenAI compatible
    const endpoint = `${normalizeOpenAiEndpointBase(runtime.baseUrl)}/chat/completions`;
    const userContent =
      images.length > 0
        ? [
            ...images.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            })),
            { type: 'text', text: `${promptText}\n\n${req.openaiJsonHint}` },
          ]
        : `${promptText}\n\n${req.openaiJsonHint}`;

    const reasoningEffort =
      req.thinkingMode === 'off'
        ? 'minimal'
        : req.thinkingMode === 'low'
          ? 'low'
          : req.thinkingMode === 'medium'
            ? 'medium'
            : undefined;

    const doRequest = async (opts: {
      withResponseFormat: boolean;
      withReasoningEffort: boolean;
    }): Promise<SseStreamResult> => {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.apiKey}`,
        },
        body: JSON.stringify({
          model: runtime.model,
          stream: true,
          max_tokens: req.maxTokens ?? 8192,
          ...(opts.withResponseFormat ? { response_format: { type: 'json_object' } } : {}),
          ...(opts.withReasoningEffort && reasoningEffort
            ? { reasoning_effort: reasoningEffort }
            : {}),
          messages: [
            {
              role: 'system',
              content:
                req.systemPrompt ||
                '你是住宅建筑 BIM 与室内空间规划专家。请严格只输出合法的单个 JSON 对象，不要包含额外解释文本。',
            },
            { role: 'user', content: userContent },
          ],
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new ProviderLlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
      }

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const json = (await res.json()) as {
          choices?: Array<{
            message?: { content?: string; reasoning_content?: string };
            finish_reason?: string | null;
          }>;
        };
        const content = json.choices?.[0]?.message?.content || '';
        const reasoning = json.choices?.[0]?.message?.reasoning_content || '';
        return {
          text: extractJsonFromModelText(content),
          finishReason: json.choices?.[0]?.finish_reason ?? null,
          reasoningChars: reasoning.length,
          contentChars: content.length,
        };
      }

      return readOpenAiSseStream(res, req.progressLabel, req.onProgress);
    };

    const streamRes = await callWithRetry(async () => {
      try {
        const firstRes = await doRequest({
          withResponseFormat: true,
          withReasoningEffort: Boolean(reasoningEffort),
        });
        // If hidden reasoning exhausted max_tokens before emitting any JSON content, retry without reasoning_effort
        if (!firstRes.text && firstRes.finishReason === 'length' && reasoningEffort && reasoningEffort !== 'minimal') {
          console.warn(
            `[visionAdapter] Empty content with finish_reason=length (reasoningChars=${firstRes.reasoningChars}) for ${runtime.model}, retrying without reasoning_effort...`
          );
          return await doRequest({ withResponseFormat: true, withReasoningEffort: false });
        }
        return firstRes;
      } catch (err) {
        if (err instanceof ProviderLlmError && err.status === 400) {
          if (reasoningEffort) {
            try {
              return await doRequest({ withResponseFormat: true, withReasoningEffort: false });
            } catch (err2) {
              if (err2 instanceof ProviderLlmError && err2.status === 400) {
                return await doRequest({ withResponseFormat: false, withReasoningEffort: false });
              }
              throw err2;
            }
          }
          return await doRequest({ withResponseFormat: false, withReasoningEffort: false });
        }
        throw err;
      }
    });

    return {
      rawText: streamRes.text,
      latencyMs: Date.now() - startedAt,
      finishReason: streamRes.finishReason,
      reasoningChars: streamRes.reasoningChars,
      contentChars: streamRes.contentChars,
    };
  }

  async invokeStructuredJson<T>(
    runtime: ResolvedSlotRuntime,
    req: VisionJsonRequest
  ): Promise<{ data: T; rawText: string; latencyMs: number }> {
    const { rawText, latencyMs, finishReason, reasoningChars, contentChars } =
      await this.invokeRawStructuredJson(runtime, req);
    if (!rawText) {
      console.error(
        `[visionAdapter] Empty structured JSON response: model=${runtime.model} protocol=${runtime.protocol} thinking=${req.thinkingMode ?? 'default'} maxTokens=${req.maxTokens ?? 8192} finishReason=${finishReason ?? 'null'} reasoningChars=${reasoningChars ?? 0} contentChars=${contentChars ?? 0} latencyMs=${latencyMs}`
      );
      if (finishReason === 'length') {
        throw new ProviderLlmError(
          502,
          `模型输出超出长度上限（finish_reason=length，思考消耗 ${reasoningChars ?? 0} 字符）导致正文 JSON 为空，请重试`
        );
      }
      throw new ProviderLlmError(502, '模型未返回有效的结构化 JSON 响应');
    }
    try {
      const data = JSON.parse(rawText) as T;
      return { data, rawText, latencyMs };
    } catch {
      console.error(
        `[visionAdapter] Invalid JSON response: model=${runtime.model} finishReason=${finishReason ?? 'null'} reasoningChars=${reasoningChars ?? 0} contentChars=${contentChars ?? rawText.length} sample=${JSON.stringify(rawText.slice(0, 200))}`
      );
      if (finishReason === 'length') {
        throw new ProviderLlmError(
          502,
          '模型输出超出长度上限（finish_reason=length）导致 JSON 被截断，请重试或精简户型/需求'
        );
      }
      throw new ProviderLlmError(502, `模型返回 JSON 解析失败：${rawText.slice(0, 160)}`);
    }
  }
}

export const defaultVisionAdapter = new UnifiedVisionAdapter();
