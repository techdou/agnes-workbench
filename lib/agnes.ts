// Agnes API 客户端 —— 从 agnes_api.py 移植
// 支持:文本生成、文生图、图生图、文生视频、图生视频、多图视频、关键帧动画
// 中文 prompt 自动翻译为英文
//
// ── Agnes API 返回结构参考(OpenAI 兼容) ──
// 文本 POST /v1/chat/completions:
//   { choices: [{ message: { content: string } }] }
// 图像 POST /v1/images/generations:
//   { url: string } | { image_url: string } | { data: [{ url | image_url }] }
// 视频 POST /v1/videos:
//   { video_id: string } | { task_id: string } | { id: string, status: string }
// 视频 GET /v1/videos/{id} 或 /agnesapi?video_id=&model_name=:
//   { status, progress?, video_url | url } (status: queued|in_progress|completed|failed)

const BASE_URL = process.env.AGNES_BASE_URL || 'https://apihub.agnes-ai.com';
// 默认模型名(可被调用方覆盖:settings 面板自定义模型 or body 参数)
// [2026-10-22] 视频迁移:agnes-video-v2.0 已从 /v1/models 下线(实测 get_channel_failed),
// 免费档仅剩 agnes-video-2.5-flash(限时免费,720P,新参数体系)。
const DEFAULT_TEXT_MODEL = 'agnes-3.0-flash';
const DEFAULT_IMAGE_MODEL = 'agnes-image-2.5-flash';
const DEFAULT_VIDEO_MODEL = 'agnes-video-2.5-flash';

// API key 解析:优先用客户端通过 X-Agnes-Key 请求头传来的 key,其次环境变量
// [C2] 不再用模块级变量(并发请求会串 key),改成函数参数透传
function resolveApiKey(override?: string | null): string {
  const key = override || process.env.AGNES_API_KEY;
  if (!key) throw new Error('AGNES_API_KEY 未配置,请在设置面板填写或检查环境变量');
  return key;
}

// ---------- 调用上下文(统一装 API key + 模型覆盖) ----------
// route 从请求头/body 构造,透传给 agnes.ts 函数,避免每个函数都加一堆参数
export interface CallContext {
  apiKey?: string | null;
  textModel?: string;
  imageModel?: string;
  videoModel?: string;
  baseUrl?: string;        // [H2] 覆盖默认 API 地址
  autoTranslate?: boolean; // [H3] 是否自动翻译中文 prompt
}

// ---------- 类型定义(替代 any) ----------

// Agnes API 返回的 JSON 结构(宽松类型,因为字段名不固定)
type AgnesJson = Record<string, unknown>;

interface ChatCompletionResponse {
  choices?: { message: { content: string } }[];
}

// ---------- 基础请求 ----------
// [C2] apiKey 参数显式透传,避免模块级状态并发污染

async function requestJson<T = AgnesJson>(
  method: string,
  path: string,
  payload?: Record<string, unknown>,
  apiKeyOverride?: string | null,
  timeoutMs = 120000,
  baseUrlOverride?: string
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = payload ? JSON.stringify(payload) : undefined;
    // [S-HIGH] baseUrl 覆盖安全规则:
    //   env AGNES_API_KEY 是服务端资产,使用它的请求不允许被请求参数指定上游地址,
    //   否则恶意网页可让本地 dev 服务端把 env key 发到任意 URL。
    //   自带 key(X-Agnes-Key)的请求不受限 —— 自建网关用户自带 key 自己负责。
    if (baseUrlOverride && !apiKeyOverride) {
      throw new Error('使用服务端 env API Key 时,不允许请求级 baseUrl 覆盖(请在服务端配置 AGNES_BASE_URL)');
    }
    // [H2] Base URL 容错:用户可能填了末尾 / 或 /v1,统一处理避免 /v1/v1/ 重复
    let baseUrl = baseUrlOverride || BASE_URL;
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new Error(`baseUrl 仅允许 http(s) 协议,当前 ${baseUrl}`);
    }
    if (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
    if (baseUrl.endsWith('/v1')) baseUrl = baseUrl.slice(0, -3);
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${resolveApiKey(apiKeyOverride)}`,
        'Content-Type': 'application/json',
      },
      body,
      signal: controller.signal,
      // Agnes 返回的 URL 是外部域,这里不缓存,由前端代理处理
      cache: 'no-store',
    });
    const text = await resp.text();
    if (!resp.ok) {
      // 提取 Agnes 返回的友好错误信息(不是整段 JSON)
      let friendlyMsg = `HTTP ${resp.status}`;
      let extracted = false;
      try {
        const errJson = JSON.parse(text);
        // 尝试多种常见错误结构:OpenAI 风格 / 简单 message / detail
        const msg = errJson?.error?.message || errJson?.message || errJson?.detail
          || (typeof errJson?.error === 'string' ? errJson.error : null);
        if (msg) { friendlyMsg = String(msg); extracted = true; }
      } catch {
        // 非 JSON,走纯文本
      }
      // [BugFix] JSON parse 成功但没命中已知错误结构时,之前丢弃了 body,
      // 用户只看到无意义的 "HTTP 429"。现在保留原始片段用于排障。
      if (!extracted && text) {
        friendlyMsg += `: ${text.slice(0, 200)}`;
      }
      // 用自定义 Error 保留状态码,让 route 层能透传(503 不该包成 500)
      const err = new Error(friendlyMsg) as Error & { statusCode?: number };
      err.statusCode = resp.status;
      throw err;
    }
    return (text ? JSON.parse(text) : {}) as T;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 中文 → 英文 prompt 翻译 ----------

function needsTranslation(prompt: string, autoTranslate?: boolean): boolean {
  // [H3] 如果设置面板关闭了自动翻译,直接返回 false
  if (autoTranslate === false) return false;
  // 含非 ASCII 字符就翻
  return /[^\x00-\x7F]/.test(prompt);
}

export async function translatePromptToEnglish(prompt: string, ctx?: CallContext): Promise<string> {
  if (!needsTranslation(prompt, ctx?.autoTranslate)) return prompt;
  const data = await requestJson<ChatCompletionResponse>('POST', '/v1/chat/completions', {
    model: ctx?.textModel || DEFAULT_TEXT_MODEL,
    messages: [
      {
        role: 'system',
        content:
          'Translate the user image/video generation prompt into fluent English. ' +
          'Preserve all concrete visual details, style words, camera motion, lighting, ' +
          'composition constraints, and negative instructions. Return only the English prompt.',
      },
      { role: 'user', content: prompt },
    ],
    temperature: 0,
    max_tokens: 800,
  }, ctx?.apiKey, 120000, ctx?.baseUrl);
  const translated = data.choices?.[0]?.message?.content?.trim();
  if (!translated) throw new Error('翻译失败:返回为空');
  return translated;
}

// ---------- 文本生成 ----------

export interface TextResult {
  content: string;
  raw: unknown;
}

export async function generateText(
  prompt: string,
  opts?: { system?: string; temperature?: number; maxTokens?: number },
  ctx?: CallContext
): Promise<TextResult> {
  const messages: { role: string; content: string }[] = [];
  if (opts?.system) messages.push({ role: 'system', content: opts.system });
  messages.push({ role: 'user', content: prompt });
  const data = await requestJson<ChatCompletionResponse>('POST', '/v1/chat/completions', {
    model: ctx?.textModel || DEFAULT_TEXT_MODEL,
    messages,
    temperature: opts?.temperature ?? 0.7,
    max_tokens: opts?.maxTokens ?? 1024,
  }, ctx?.apiKey, 120000, ctx?.baseUrl);
  return {
    content: data.choices?.[0]?.message?.content ?? '',
    raw: data,
  };
}

// ---------- 图像生成 ----------

export interface ImageResult {
  urls: string[];
  raw: unknown;
}

// 从 Agnes 返回结构里提取图片 URL
// [BugFix] 与 extractVideoUrl 对齐:扩充输出字段名 + metadata 递归 + b64_json 兼容
// 只查输出语义的字段(url/image_url/output_url),不扫描 input_image 等输入字段
// 导出供单元测试验证提取逻辑(不依赖网络)
const IMAGE_OUTPUT_KEYS = ['url', 'image_url', 'output_url'] as const;
const IMAGE_RE = /^https?:\/\//i;
export function extractImageUrls(data: AgnesJson): string[] {
  const urls: string[] = [];
  const pushIfUrl = (v: unknown) => {
    if (typeof v === 'string' && IMAGE_RE.test(v)) urls.push(v);
  };
  // b64_json 兼容:Agnes 可能忽略 response_format:'url' 返回 base64
  if (typeof data?.b64_json === 'string' && data.b64_json.length > 0) {
    urls.push(`data:image/png;base64,${data.b64_json}`);
  }
  for (const key of IMAGE_OUTPUT_KEYS) {
    pushIfUrl(data?.[key]);
  }
  // metadata 递归(与 extractVideoUrl 对等)
  const meta = data?.metadata;
  if (meta && typeof meta === 'object') {
    for (const key of IMAGE_OUTPUT_KEYS) {
      pushIfUrl((meta as AgnesJson)?.[key]);
    }
  }
  if (Array.isArray(data?.data)) {
    for (const item of data.data) {
      if (item && typeof item === 'object') {
        for (const key of IMAGE_OUTPUT_KEYS) {
          pushIfUrl((item as AgnesJson)?.[key]);
        }
        // 兼容 b64_json 在 data[] 里的情况
        // [BugFix 2026-08-27] Agnes 现在在 data[] 里返回 b64_json:"" 空串占位
        // (与 url 并存),不过滤会混进 "data:image/png;base64," 无效条目
        const b64 = (item as AgnesJson)?.b64_json;
        if (typeof b64 === 'string' && b64.length > 0) {
          urls.push(`data:image/png;base64,${b64}`);
        }
      }
    }
  }
  return [...new Set(urls)];
}

// 文生图
export async function textToImage(prompt: string, size = '1024x768', ctx?: CallContext): Promise<ImageResult> {
  const englishPrompt = await translatePromptToEnglish(prompt, ctx);
  // [Robust] 图像生成单次实测 10~30s,留 90s 余量;默认 120s 卡太久体验差
  const data = await requestJson<AgnesJson>('POST', '/v1/images/generations', {
    model: ctx?.imageModel || DEFAULT_IMAGE_MODEL,
    prompt: englishPrompt,
    size,
    extra_body: { response_format: 'url' },
  }, ctx?.apiKey, 90000, ctx?.baseUrl);
  return { urls: extractImageUrls(data), raw: data };
}

// 图生图 / 图片编辑 —— 支持多图参考(实测 agnes-image-2.1-flash 会融合多张参考图)
export async function imageToImage(
  prompt: string,
  inputImageUrls: string[],
  size = '1024x768',
  ctx?: CallContext
): Promise<ImageResult> {
  const englishPrompt = await translatePromptToEnglish(prompt, ctx);
  // [Robust] 图像生成单次实测 10~30s,留 90s 余量;默认 120s 卡太久体验差
  const data = await requestJson<AgnesJson>('POST', '/v1/images/generations', {
    model: ctx?.imageModel || DEFAULT_IMAGE_MODEL,
    prompt: englishPrompt,
    size,
    extra_body: {
      image: inputImageUrls,
      response_format: 'url',
    },
  }, ctx?.apiKey, 90000, ctx?.baseUrl);
  return { urls: extractImageUrls(data), raw: data };
}

// ---------- 视频生成(异步) ----------

export interface VideoCreateResult {
  videoId?: string;
  taskId?: string;
  id?: string;
  status: string;
  raw: unknown;
}

function validateVideoArgs(model: string, opts: {
  numFrames?: number;
  frameRate?: number;
  width?: number;
  height?: number;
  seconds?: string;
  aspectRatio?: string;
}) {
  if (model.startsWith('agnes-video-2.5')) {
    // 2.5 系列:seconds "4"-"12" 字符串 + aspect_ratio 枚举,无帧数/宽高约束
    const secs = Number(opts.seconds ?? '5');
    if (!Number.isInteger(secs) || secs < 4 || secs > 12) {
      throw new Error(`seconds 必须是 "4"-"12" 的整数字符串,当前 ${opts.seconds}`);
    }
    const AR = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
    if (opts.aspectRatio && !AR.includes(opts.aspectRatio)) {
      throw new Error(`aspect_ratio 仅支持 ${AR.join('/')},当前 ${opts.aspectRatio}`);
    }
    return;
  }
  // v2.0 旧 schema 校验(自定义网关兼容路径)
  const { numFrames, frameRate, width, height } = opts;
  if (numFrames != null) {
    if (numFrames > 441 || (numFrames - 1) % 8 !== 0) {
      throw new Error(`num_frames 必须满足 8n+1 且 ≤441,当前 ${numFrames}`);
    }
  }
  if (frameRate != null && (frameRate < 1 || frameRate > 60)) {
    throw new Error(`frame_rate 必须在 1-60,当前 ${frameRate}`);
  }
  if (width != null && (width <= 0 || width % 8 !== 0)) {
    throw new Error(`width 必须是正整数且为 8 的倍数,当前 ${width}`);
  }
  if (height != null && (height <= 0 || height % 8 !== 0)) {
    throw new Error(`height 必须是正整数且为 8 的倍数,当前 ${height}`);
  }
}

// 从创建响应里提取任务标识(字段名可能是 video_id / task_id / id)
function pickVideoId(data: AgnesJson): { id?: string; kind: 'video_id' | 'task_id' } {
  if (typeof data?.video_id === 'string' && data.video_id) {
    return { id: data.video_id, kind: 'video_id' };
  }
  for (const key of ['task_id', 'id']) {
    if (typeof data?.[key] === 'string' && data[key]) {
      return { id: data[key] as string, kind: 'task_id' };
    }
  }
  return { kind: 'task_id' };
}

export interface VideoOptions {
  // v2.0 旧 schema 字段(agnes-video-v2.0 已下线,保留给自定义网关/兼容模型)
  width?: number;
  height?: number;
  numFrames?: number;
  frameRate?: number;
  negativePrompt?: string;
  // 2.5 系列字段(seconds 字符串 "4"-"12";aspect_ratio 枚举;flash 固定 720P 由客户端写死)
  seconds?: string;
  aspectRatio?: string;
  seed?: number;
}

// ---------- [L2] 视频创建公共逻辑(三个 create* 合并) ----------
// [2026-10-22] 按模型前缀分支:agnes-video-2.5* 走新 schema,其余走 v2.0 旧 schema。
// shape 描述生成形态(text/单图首帧/多图),与模型无关;schema 映射集中在这里。

type VideoShape =
  | { kind: 'text' }
  | { kind: 'image'; url: string }
  | { kind: 'multi'; urls: string[]; mode: 'keyframes' | 'ti2vid' };

/**
 * 内部:构造 payload → 发请求 → 解析 id,三个 create* 共用
 */
async function createVideoTask(
  prompt: string,
  opts: VideoOptions,
  shape: VideoShape,
  ctx?: CallContext
): Promise<VideoCreateResult> {
  const model = ctx?.videoModel || DEFAULT_VIDEO_MODEL;
  validateVideoArgs(model, opts);
  const englishPrompt = await translatePromptToEnglish(prompt, ctx);

  let payload: Record<string, unknown>;
  if (model.startsWith('agnes-video-2.5')) {
    // 2.5 新 schema:mode 必填(text/keyframe/reference);seconds/size/aspect_ratio;
    // 禁 width/height/fps/num_frames/negative_prompt(发即 400 forbidden field)。
    // 形态映射(保持 v2.0 语义):文生→text;单图→keyframe+first_frame(首帧驱动);
    // keyframes(2图)→keyframe+first/last;ti2vid(多图融合)→reference+images(flash ≤5 张,超限 API 报错透传)
    payload = {
      model,
      prompt: englishPrompt,
      mode: shape.kind === 'text' ? 'text'
        : shape.kind === 'image' ? 'keyframe'
        : shape.mode === 'keyframes' ? 'keyframe' : 'reference',
      seconds: opts.seconds ?? '5',
      size: '720P',
      aspect_ratio: opts.aspectRatio ?? '16:9',
    };
    if (shape.kind === 'image') {
      payload.first_frame = shape.url;
    } else if (shape.kind === 'multi') {
      if (shape.mode === 'keyframes') {
        if (shape.urls[0]) payload.first_frame = shape.urls[0];
        if (shape.urls[1]) payload.last_frame = shape.urls[1];
      } else {
        payload.images = shape.urls;
      }
    }
    if (opts.seed != null) payload.seed = opts.seed;
  } else {
    // v2.0 旧 schema(官方已下线,保留给自定义 Agnes 兼容网关)
    payload = shape.kind === 'text'
      ? { model, prompt: englishPrompt }
      : shape.kind === 'image'
        ? { model, prompt: englishPrompt, image: shape.url }
        : { model, prompt: englishPrompt, extra_body: { image: shape.urls, mode: shape.mode } };
    for (const [k, v] of Object.entries({
      width: opts.width,
      height: opts.height,
      num_frames: opts.numFrames,
      frame_rate: opts.frameRate,
      seed: opts.seed,
      negative_prompt: opts.negativePrompt,
    })) {
      if (v != null) payload[k] = v;
    }
  }

  const data = await requestJson<AgnesJson>('POST', '/v1/videos', payload, ctx?.apiKey, 120000, ctx?.baseUrl);
  const { id, kind } = pickVideoId(data);
  // [BugFix] 创建响应里必须有任务 id,否则后续状态查询无的放矢。
  if (!id) {
    throw new Error(`视频创建响应未包含任务 id,原始响应: ${JSON.stringify(data).slice(0, 500)}`);
  }
  return {
    videoId: kind === 'video_id' ? id : undefined,
    taskId: kind === 'task_id' ? id : undefined,
    id,
    status: typeof data?.status === 'string' ? data.status : 'queued',
    raw: data,
  };
}

// 文生视频:创建任务
export function createTextToVideo(
  prompt: string,
  opts: VideoOptions = {},
  ctx?: CallContext
): Promise<VideoCreateResult> {
  return createVideoTask(prompt, opts, { kind: 'text' }, ctx);
}

// 图生视频:创建任务(单张参考图,首帧驱动语义)
export function createImageToVideo(
  prompt: string,
  imageUrl: string,
  opts: VideoOptions = {},
  ctx?: CallContext
): Promise<VideoCreateResult> {
  return createVideoTask(prompt, opts, { kind: 'image', url: imageUrl }, ctx);
}

// 多图视频 / 关键帧动画:创建任务
export function createMultiImageVideo(
  prompt: string,
  imageUrls: string[],
  mode: 'keyframes' | 'ti2vid',
  opts: VideoOptions = {},
  ctx?: CallContext
): Promise<VideoCreateResult> {
  return createVideoTask(prompt, opts, { kind: 'multi', urls: imageUrls, mode }, ctx);
}

// ---------- 视频状态查询 ----------

export interface VideoStatusResult {
  // [BugFix] 实测 Agnes 不同路径返回的 status 值不同:
  // /v1/videos/{id}: queued | in_progress | completed | failed
  // /agnesapi: pending | inference | completed | failed
  // 这里用 string 兜底,只关心终态 completed/failed
  status: 'queued' | 'pending' | 'in_progress' | 'inference' | 'completed' | 'failed' | string;
  progress?: number;
  url?: string; // 完成时的下载 URL
  error?: string;
  raw: unknown;
}

// 导出供单元测试验证 URL 提取逻辑(不依赖网络)
export function extractVideoUrl(data: AgnesJson): string | undefined {
  // [H4] 删掉 remixed_from_video_id:语义是"源视频 ID"不是下载 URL,
  // 服务商哪天把它写成 URL 会把别人的源视频 URL 当下载链接返回

  // [BugFix] Agnes 不同生成模式(文生视频 / 图生视频 / 多图视频)返回结构不同,
  // URL 可能藏在顶层或 metadata 的各种字段里。用"显式输出字段名优先"策略,
  // 只查语义明确为"输出"的字段(video_url / url / output_url / download_url / result_url),
  // 不做无差别深度搜索 —— 避免误提取图生视频回显的输入图 URL(image / image_url)。
  const OUTPUT_KEYS = ['video_url', 'url', 'output_url', 'download_url', 'result_url'];
  for (const key of OUTPUT_KEYS) {
    const v = data?.[key];
    if (typeof v === 'string' && /^https?:\/\//.test(v)) return v;
  }
  // [BugFix] metadata 段递归:图生视频完成态 URL 可能不在 metadata.url,
  // 而在 metadata.video_url / metadata.output_url / metadata.result.url 等。
  // 之前只硬查 metadata.url 单一路径(不像 data[] 段那样递归),
  // 导致图生视频 status=completed 却报"未返回 URL"。
  const meta = data?.metadata;
  if (meta && typeof meta === 'object') {
    const u = extractVideoUrl(meta as AgnesJson);
    if (u) return u;
  }
  if (Array.isArray(data?.data)) {
    for (const item of data.data) {
      if (item && typeof item === 'object') {
        const u = extractVideoUrl(item as AgnesJson);
        if (u) return u;
      }
    }
  }
  return undefined;
}

export async function getVideoStatus(identifier: string, ctx?: CallContext): Promise<VideoStatusResult> {
  // [BugFix 2026-08-27] Agnes 服务端升级后(模型列表新增 agnes-video-2.5 系列),
  // 创建响应的 video_id 从 'task_xxx' 格式变为 'video_<base64>' 长串格式。
  // 旧逻辑无条件先走 legacy /v1/videos/{id}——该端点只认 task_xxx,
  // 拿 video_<base64> 查返回 400 {"code":"task_not_exist"}(注意:不是 404),
  // 所以"仅 404 才 fallback"永不触发,轮询直接报 task_not_exist,视频全挂。
  // 实测端点矩阵(2026-08-27):
  //   GET /v1/videos/{task_xxx}                              → 200 正常
  //   GET /v1/videos/{video_<base64>}                        → 400 task_not_exist
  //   GET /agnesapi?video_id=video_<base64>&model_name=...   → 200 正常(官方推荐)
  // 修法:按 id 前缀选主端点(video_ → /agnesapi,其余 → legacy),
  // 主端点 404/400 时换备用端点再试一次(前缀路由不绝对可靠:
  // 2026-07 之前 video_id 字段值就曾是 task_ 开头,Agnes 格式反复变过)。
  const parseResult = (data: AgnesJson): VideoStatusResult => {
    const status = String(data?.status ?? '');
    const url = extractVideoUrl(data);
    // [诊断] 视频完成但提取不到 URL 时,把完整响应打到控制台
    // 用于定位 Agnes 返回结构里 URL 到底藏在哪个字段
    if (status === 'completed' && !url) {
      console.warn('[诊断] 视频完成但未提取到 URL,完整响应:', JSON.stringify(data, null, 2));
    }
    return {
      status,
      progress: typeof data?.progress === 'number' ? data.progress : undefined,
      url,
      error: data?.error ? JSON.stringify(data.error) : undefined,
      raw: data,
    };
  };

  const viaLegacy = () =>
    requestJson<AgnesJson>('GET', `/v1/videos/${encodeURIComponent(identifier)}`, undefined, ctx?.apiKey, 120000, ctx?.baseUrl);
  const viaAgnesApi = () => {
    const q = new URLSearchParams({ video_id: identifier, model_name: ctx?.videoModel || DEFAULT_VIDEO_MODEL });
    return requestJson<AgnesJson>('GET', `/agnesapi?${q.toString()}`, undefined, ctx?.apiKey, 120000, ctx?.baseUrl);
  };

  const isVideoId = identifier.startsWith('video_');
  const primary = isVideoId ? viaAgnesApi : viaLegacy;
  const fallback = isVideoId ? viaLegacy : viaAgnesApi;

  try {
    return parseResult(await primary());
  } catch (e) {
    const err = e as Error & { statusCode?: number };
    // 404(端点不认此 id) / 400(task_not_exist 等)→ 换备用端点重试;
    // 401 鉴权失败 / 5xx 服务端错误 / 网络错误换路无意义,直接抛
    if (err?.statusCode !== 404 && err?.statusCode !== 400) throw e;
  }
  return parseResult(await fallback());
}

// ---------- 导出模型常量(给 UI 提示用) ----------

export const MODELS = {
  TEXT: DEFAULT_TEXT_MODEL,
  IMAGE: DEFAULT_IMAGE_MODEL,
  VIDEO: DEFAULT_VIDEO_MODEL,
};
