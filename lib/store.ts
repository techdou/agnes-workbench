'use client';

// 全局画布状态 + 节点执行引擎
// 支持:项目制(IndexedDB 多画布)、自动保存、上游自动拓扑执行、轮询取消、指数退避、连线类型校验
import { create } from 'zustand';
import { temporal } from 'zundo';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type OnConnect,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import { getUpstreamNodes, collectUpstreamOutputs, wouldCreateCycle, topologicalLayers, CYCLE_ERROR, VIDEO_NODE_TYPES } from './workflow';
import { toast } from './useToast';
import { t } from './i18n';
import {
  getProject,
  saveProject,
  type Project,
} from './db';
import { useSettings } from './settings';
import { buildEnhanceSystemPrompt } from './prompt-templates';
import { resolveTargetType, resolveMentions, collectAutoTexts } from './prompt-resolve';

// ---------- API 调用封装 ----------

// 统一构建请求头:注入 settings 里的 API Key(可选覆盖 .env)
function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = useSettings.getState().settings.apiKey;
  if (apiKey) headers['X-Agnes-Key'] = apiKey;
  return headers;
}

// 读 settings 里的模型名+baseUrl+autoTranslate(透传给 API route)
function modelParams(): Record<string, unknown> {
  const s = useSettings.getState().settings;
  const params: Record<string, unknown> = {};
  if (s.textModel) params.textModel = s.textModel;
  if (s.imageModel) params.imageModel = s.imageModel;
  if (s.videoModel) params.videoModel = s.videoModel;
  if (s.baseUrl) params.baseUrl = s.baseUrl;           // [H2]
  params.autoTranslate = s.autoTranslate;               // [H3]
  return params;
}

// 友好化 API 错误:5xx/限流/鉴权错误给中文提示
function friendlyApiError(status: number, msg: string): string {
  if (status === 401) return 'API Key 无效,请检查设置';
  if (status === 403) return 'API Key 无访问权限,请检查设置';
  if (status === 408) return '请求超时,请稍后重试';
  if (status === 429) return '请求过于频繁,请稍后重试';
  if (status === 500) return 'Agnes 服务异常,请稍后重试';
  if (status === 502) return 'Agnes 网关异常,请稍后重试';
  if (status === 503) return '服务繁忙,请稍后重试';
  if (status === 504) return 'Agnes 服务超时,请稍后重试';
  if (status >= 500) return 'Agnes 服务暂不可用,请稍后重试';
  return msg;
}

// [Robust] 识别网络层错误:fetch 抛 TypeError("Failed to fetch") 或 AbortError(超时)
// 这些都值得重试,不该当成业务错误抛给用户
function isNetworkError(err: unknown): boolean {
  if (err instanceof Error) {
    const name = err.name;
    const msg = err.message;
    if (name === 'AbortError') return true;                  // 超时(我们的 AbortController)
    if (name === 'TypeError') return true;                   // Failed to fetch / 网络断开
    if (/Failed to fetch|NetworkError|networkerror/i.test(msg)) return true;
  }
  return false;
}

// [Robust] 带超时 + 指数退避重试的 fetch 封装
// - 每次 attempt 独立 AbortController 控制超时
// - 网络错误/5xx/429 自动重试,鉴权/参数错误不重试
// - 429 优先读 Retry-After 头,退避上限 30s
async function fetchWithRetry(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {},
  retries = 2
): Promise<Response> {
  const { timeoutMs = 100000, ...init } = options;
  const baseBackoffs = [1000, 3000]; // 第 1 次重试等 1s,第 2 次等 3s

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // 合并外部 signal(如节点取消)和超时 signal:任一触发都中止
    const externalSignal = init.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const resp = await fetch(url, { ...init, signal: controller.signal });

      // 4xx 非限流:不重试,直接返回(让上层友好化处理)
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
        return resp;
      }
      // 5xx / 429:可重试。若是最后一次尝试,也直接返回让上层报错
      if ((resp.status >= 500 || resp.status === 429) && attempt < retries) {
        let waitMs = baseBackoffs[attempt] ?? 3000;
        // 429 优先用 Retry-After(秒),但封顶 30s
        if (resp.status === 429) {
          const retryAfter = resp.headers.get('Retry-After');
          if (retryAfter) {
            const parsed = parseInt(retryAfter, 10);
            if (!isNaN(parsed)) waitMs = Math.min(parsed * 1000, 30000);
          }
        }
        // jitter ±200ms,避免雷同性并发重试
        const jitter = (Math.random() - 0.5) * 400;
        await new Promise((r) => setTimeout(r, waitMs + jitter));
        continue;
      }
      return resp;
    } catch (err) {
      lastErr = err;
      // 外部取消(节点 CANCEL/切项目):直接抛,不重试
      if (externalSignal?.aborted) throw err;
      // 非网络错误(业务异常/编程错误)直接抛,别浪费时间重试
      if (!isNetworkError(err)) throw err;
      if (attempt < retries) {
        const waitMs = baseBackoffs[attempt] ?? 3000;
        const jitter = (Math.random() - 0.5) * 400;
        await new Promise((r) => setTimeout(r, waitMs + jitter));
        continue;
      }
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
  // 重试耗尽:抛网络错误,上层 friendlyApiError 会转成中文提示
  throw lastErr instanceof Error
    ? new Error(`网络请求失败(已重试 ${retries} 次):${lastErr.message}`)
    : new Error(`网络请求失败(已重试 ${retries} 次)`);
}

// [C3] signal 参数:节点取消时 abort 在途请求(否则 CANCEL 后节点要等
// 100s 超时×3 次重试全部跑完才恢复 idle)
async function callImage(
  mode: 'text-to-image' | 'image-to-image',
  prompt: string,
  size: string,
  inputImageUrls?: string[],
  signal?: AbortSignal
): Promise<{ urls: string[] }> {
  // [Robust] 图像生成端到端含翻译,实测 10~30s,客户端 100s 超时 + 2 次重试
  const resp = await fetchWithRetry('/api/agnes/image', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ mode, prompt, size, inputImageUrls, ...modelParams() }),
    timeoutMs: 100000,
    signal,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(friendlyApiError(resp.status, err.error || `HTTP ${resp.status}`));
  }
  return resp.json();
}

async function callText(prompt: string, system?: string, signal?: AbortSignal): Promise<string> {
  // [Robust] LLM 文本生成通常较快,60s 超时足够;扩写场景偶发慢响应靠重试兜底
  const resp = await fetchWithRetry('/api/agnes/text', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ prompt, system, temperature: 0.7, ...modelParams() }),
    timeoutMs: 60000,
    signal,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(friendlyApiError(resp.status, err.error || `HTTP ${resp.status}`));
  }
  const r = await resp.json();
  if (!r.content) throw new Error('文本 API 未返回内容');
  return r.content as string;
}

async function callVideoCreate(body: Record<string, unknown>, signal?: AbortSignal): Promise<{ videoId?: string; id?: string; status: string }> {
  // [Robust] 视频任务创建实测 <1s,但偶有排队,60s 超时 + 2 次重试
  const resp = await fetchWithRetry('/api/agnes/video/create', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ ...body, ...modelParams() }),
    timeoutMs: 60000,
    signal,
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(friendlyApiError(resp.status, err.error || `HTTP ${resp.status}`));
  }
  return resp.json();
}

async function callVideoStatus(id: string, signal?: AbortSignal): Promise<{ status: string; progress?: number; url?: string; error?: string }> {
  const s = useSettings.getState().settings;
  const params = new URLSearchParams({ id });
  if (s.videoModel) params.set('videoModel', s.videoModel);
  if (s.baseUrl) params.set('baseUrl', s.baseUrl);
  // [Robust] 状态查询要快(轮询高频),30s 超时 + 仅 1 次重试;
  // 不多重试避免和上层 pollVideo 轮询叠加拖慢单次查询
  const resp = await fetchWithRetry(`/api/agnes/video/status?${params}`, {
    headers: authHeaders(),
    timeoutMs: 30000,
    signal,
  }, 1);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(friendlyApiError(resp.status, err.error || `HTTP ${resp.status}`));
  }
  return resp.json();
}

// [BugFix] projectId 改成参数传入(executeNode 开始时快照),
// 避免 cacheUrl 在 await 期间用户切换项目导致跨项目污染。
async function cacheUrl(url: string, type: 'image' | 'video', prompt?: string, projectId?: string): Promise<string> {
  try {
    const resp = await fetch('/api/cache/item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, type, prompt, projectId }),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data.localUrl) return data.localUrl;
    }
  } catch {
    /* 缓存失败不阻塞 */
  }
  return url;
}

// ---------- 节点工厂 ----------

// 用 crypto.randomUUID 保证跨刷新/跨会话唯一(模块级 counter 刷新会重置)
export function genId(prefix: string): string {
  const uuid = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${uuid}`;
}

// [H5] 加大节点布局间距,避免重叠
function newPos(idx: number) {
  return { x: 80 + (idx % 4) * 380, y: 80 + Math.floor(idx / 4) * 340 };
}

// ---------- 连线类型校验 [H4] ----------

// 每种节点允许的上游类型(true 表示允许 source→target)
const ALLOWED_CONNECTIONS: Record<string, Set<string>> = {
  // 文本类节点:谁都能连进来当 prompt(但通常连 text)
  textToImage: new Set(['text']),
  imageToImage: new Set(['text', 'textToImage', 'imagePreview', 'imageToImage', 'imageInput']),
  textToVideo: new Set(['text']),
  imageToVideo: new Set(['text', 'textToImage', 'imageToImage', 'imagePreview', 'imageInput']),
  multiImageVideo: new Set(['text', 'textToImage', 'imageToImage', 'imagePreview', 'imageInput']),
  keyframe: new Set(['text', 'textToImage', 'imageToImage', 'imagePreview', 'imageInput']),
  imagePreview: new Set(['textToImage', 'imageToImage', 'imagePreview', 'imageInput']),
  videoPreview: new Set(['textToVideo', 'imageToVideo', 'multiImageVideo', 'keyframe']),
};

// ---------- 节点推荐(从 ALLOWED_CONNECTIONS 反推)----------
// 给定一个 source 节点类型,返回它可以合法连接到的 target 类型列表
// 用于"拖连线到空白处松开 → 弹出推荐节点"交互
const RECOMMENDED_TARGETS: Record<string, string[]> = (() => {
  const map: Record<string, string[]> = {};
  // 遍历所有 target 类型,看它们的 allowed set 里有没有这个 source
  for (const [targetType, allowedSources] of Object.entries(ALLOWED_CONNECTIONS)) {
    for (const sourceType of allowedSources) {
      if (!map[sourceType]) map[sourceType] = [];
      // 去重
      if (!map[sourceType].includes(targetType)) map[sourceType].push(targetType);
    }
  }
  return map;
})();

/**
 * 获取某个节点类型可以连接到的推荐目标类型列表
 * 如果没有限制(text 节点谁都能连),返回所有可作为 target 的类型
 */
export function getRecommendedTargets(sourceType: string): string[] {
  const targets = RECOMMENDED_TARGETS[sourceType];
  if (targets && targets.length > 0) return targets;
  // 没有匹配的(如 text 本身没有 outgoing 限制),返回空——由调用方 fallback 到全部
  return [];
}

function isValidConnection(connection: Connection | Edge): boolean {
  // 取 source 和 target 的节点类型
  const { nodes, edges } = useFlowStore.getState();
  const src = nodes.find((n) => n.id === connection.source);
  const tgt = nodes.find((n) => n.id === connection.target);
  if (!src || !tgt) return true; // 查不到就放行(不阻塞 React Flow 内部行为)
  const allowed = ALLOWED_CONNECTIONS[tgt.type || ''];
  if (!allowed) return true; // 目标无限制(如 text 节点谁都能连)
  if (!allowed.has(src.type || '')) return false; // 类型白名单(onConnect 处已 toast)
  // [BugFix] 环检测:同类型互连(如图生图→图生图)允许连,两个节点互连即成环,
  // 此前运行时 getUpstreamNodes 抛错但无任何 UI 反馈("点了没反应")。
  if (wouldCreateCycle(edges, connection.source!, connection.target!)) {
    toast(t('toast.connectionCycle'), 'error');
    return false;
  }
  return true;
}

// ---------- 自动保存(防抖) ----------

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleAutoSave() {
  if (!useFlowStore.getState().currentProjectId) return;
  if (saveTimer) clearTimeout(saveTimer);
  useFlowStore.getState().setSaveStatus('saving');
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    await useFlowStore.getState().persistCurrentProject();
    // 失败处理在 persistCurrentProject 内部(catch + toast + 回 idle)
  }, 1500);
}

// 冲刷挂起的防抖保存(切项目/新建项目前调用)
// [BugFix] 此前 loadProject 直接覆盖 store,编辑后 1.5s 内切项目时
// 待触发的 timer persist 的是新项目内容,旧项目最后一笔编辑静默丢失。
async function flushAutoSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const s = useFlowStore.getState();
  if (s.currentProjectId && s.saveStatus === 'saving') {
    await s.persistCurrentProject();
  }
}

// ---------- 视频 RPM 统一闸门 ----------

// [C1+F2] 所有创建视频任务的路径(runAll/多选并发运行/手动运行/递归重跑上游)
// 共享同一个 65s 间隔队列——此前只有 runAll 有节流,多选 Ctrl+Enter 并发运行
// 或手动跑下游节点(递归重跑 error 态视频上游)都会背靠背创建任务吃 429。
// 链式预约:并发调用者排队,轮到自己时补足与上一次 create 的间隔。
const VIDEO_MIN_INTERVAL_MS = 65000;
let lastVideoCreateAt = 0;
let videoSlotChain: Promise<void> = Promise.resolve();

function ensureVideoSlot(
  isCancelled?: () => boolean,
  // [F8] 等待期间回调剩余毫秒数(给节点 UI 显示 RPM 队列倒计时),归零/拿到槽位时以 0 收尾
  onWait?: (remainMs: number) => void
): Promise<void> {
  const run = async () => {
    const wait = VIDEO_MIN_INTERVAL_MS - (Date.now() - lastVideoCreateAt);
    if (wait > 0) {
      const deadline = Date.now() + wait;
      while (Date.now() < deadline) {
        // 取消:放弃槽位直接返回(未记 lastVideoCreateAt,不影响后续预约者)
        if (isCancelled?.()) return;
        onWait?.(deadline - Date.now());
        await new Promise((r) => setTimeout(r, Math.min(200, deadline - Date.now())));
      }
    }
    onWait?.(0);
    lastVideoCreateAt = Date.now();
  };
  videoSlotChain = videoSlotChain.then(run, run);
  return videoSlotChain;
}

// [F2] 简易并发信号量:最多 limit 个任务同时执行(worker 池模式)
// 给 runAll 同层节点并发调度用——图片 API 无严格 RPM,但并发无上限会
// 叠加批量生图(count×节点数)把连接数和内存顶爆
async function runWithConcurrency(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let i = 0;
  const worker = async () => {
    while (i < tasks.length) {
      const idx = i++;
      await tasks[idx]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

// ---------- Store ----------

type SaveStatus = 'idle' | 'saving' | 'saved';

interface FlowState {
  nodes: Node[];
  edges: Edge[];
  currentProjectId: string | null;
  currentProjectName: string;
  saveStatus: SaveStatus;
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  onConnect: OnConnect;
  addNode: (type: string, data?: Record<string, unknown>) => void;
  addNodeAt: (type: string, position: { x: number; y: number }, data?: Record<string, unknown>) => string;
  addNodeConnected: (type: string, position: { x: number; y: number }, sourceId: string, sourceHandle?: string) => string;
  updateNodeData: (id: string, patch: Record<string, unknown>) => void;
  runNode: (id: string, opts?: { silent?: boolean }) => Promise<void>;
  runAll: () => Promise<void>;
  deleteNode: (id: string) => void;
  deleteNodes: (ids: string[]) => void;
  duplicateNodes: (ids: string[]) => void;
  deleteEdge: (id: string) => void;
  // 项目制
  createProject: (name: string) => Promise<string>;
  loadProject: (id: string) => Promise<boolean>;
  persistCurrentProject: () => Promise<void>;
  setSaveStatus: (s: SaveStatus) => void;
  clearAll: () => void;
  // 撤销/重做
  undo: () => void;
  redo: () => void;
  // 取消节点运行
  cancelNode: (id: string) => void;
  // [C1] 取消正在进行的 runAll(下次循环检查标志后退出)
  cancelRunAll: () => void;
  // 断开节点所有连线(给右键菜单用,走 action 才能触发 autosave)
  disconnectNode: (id: string) => void;
  // [F6] 插入子图模板:id 重映射 + 整体平移到目标中心(视口中心)
  insertTemplate: (tplNodes: Node[], tplEdges: Edge[], center: { x: number; y: number }) => void;
}

// [C3] 运行中的节点控制器:节点ID → 取消函数
const runningControllers = new Map<string, () => void>();
// [M3] 运行中的节点 Promise:节点ID → 正在执行的 Promise
const runningPromises = new Map<string, Promise<void>>();

// [Temporal] 非 executeNode 的异步操作(如图片上传)注册运行状态用:
// 暂停 undo 历史 + 让 undo/redo 的"运行中"拦截生效。
// 返回 end() —— 操作结束时必须调用(资源清理以最后一个结束为准)。
// 此前 ImageInputNode 直接 update(status:'running'),不注册控制器也不
// pause temporal,上传期间退回"每击键一条历史"的污染窗口。
export function beginTransientOperation(id: string): () => void {
  runningControllers.set(id, () => {});
  useFlowStore.temporal.getState().pause();
  return () => {
    runningControllers.delete(id);
    if (runningControllers.size === 0) useFlowStore.temporal.getState().resume();
  };
}

// [C1] Run All 限流 + 取消
// Agnes 视频 RPM ≈ 1/分钟,视频创建统一走 ensureVideoSlot 闸门(见上)
// 注:store.ts 在 client bundle,env 只能 build 时注入,这里用硬编码便于审查
// [BugFix] 旧代码用全局布尔 runAllAborted,第二次 runAll 进来重置为 false,
// 第一次 runAll 从 sleep 醒来读到 false 继续跑——两轮 runAll 同时执行。
// 改成 token:每轮 runAll 拿唯一 token,循环检查 token 是否仍是自己的。
let runAllToken = 0;

// 取消所有运行并等它们真正退出(切项目/新建项目前用)
// [BugFix] 此前 loadProject 不取消运行,视频轮询在后台继续跑(最长 15 分钟),
// 期间 undo/redo 全局被拦、temporal 保持 pause、迟到 progress 回调污染新项目。
async function cancelAllAndWait(): Promise<void> {
  runAllToken++;
  for (const id of [...runningControllers.keys()]) cancelRun(id);
  await Promise.all([...runningPromises.values()].map((p) => p.catch(() => {})));
}

export const useFlowStore = create<FlowState>()(
  temporal(
    (set, get) => ({
  nodes: [],
  edges: [],
  currentProjectId: null,
  currentProjectName: '',
  saveStatus: 'idle',

  onNodesChange: (changes: NodeChange[]) => {
    set({ nodes: applyNodeChanges(changes, get().nodes) });
    scheduleAutoSave();
  },
  onEdgesChange: (changes: EdgeChange[]) => {
    set({ edges: applyEdgeChanges(changes, get().edges) });
    scheduleAutoSave();
  },
  onConnect: (conn: Connection) => {
    // [H4] 类型校验
    if (!isValidConnection(conn)) {
      toast(t('toast.connectionRejected'), 'error');
      return;
    }
    set({ edges: addEdge({ ...conn, animated: true }, get().edges) });
    scheduleAutoSave();
  },

  addNode: (type, data = {}) => {
    const id = genId(type);
    const idx = get().nodes.length;
    const node: Node = { id, type, position: newPos(idx), data: { status: 'idle', ...data } };
    set({ nodes: [...get().nodes, node] });
    scheduleAutoSave();
  },

  // 在指定坐标创建节点(给 NodeCreator / Command Palette 用),返回新节点 id
  addNodeAt: (type, position, data = {}) => {
    const id = genId(type);
    const node: Node = { id, type, position, data: { status: 'idle', ...data } };
    set({ nodes: [...get().nodes, node] });
    scheduleAutoSave();
    return id;
  },

  // 创建节点并自动从 source 连线(给"拖连线到空白松开"用),返回新节点 id
  addNodeConnected: (type, position, sourceId, sourceHandle = 'out') => {
    const id = genId(type);
    const node: Node = { id, type, position, data: { status: 'idle' } };
    const edge: Edge = {
      id: genId('edge'),
      source: sourceId,
      target: id,
      sourceHandle,
      targetHandle: 'in',
      animated: true,
    };
    set({ nodes: [...get().nodes, node], edges: [...get().edges, edge] });
    scheduleAutoSave();
    return id;
  },

  updateNodeData: (id, patch) => {
    const nodes = get().nodes;
    // [BugFix] 节点已删除时直接返回:迟到的轮询/上传回调(最长 15 分钟后)
    // 仍会对已删 id 调 update,无条件 .map 新数组会触发全量重渲染 + autosave 重写
    if (!nodes.some((n) => n.id === id)) return;
    set({
      nodes: nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
    });
    scheduleAutoSave();
  },

  // [C1] 运行节点:自动先跑完所有上游(拓扑序),再跑自己
  // [M3] 把执行体注册成 Promise 到 runningPromises,供下游 waitForPromise 直接 await
  // [H2] opts.silent=true 时,上游/自身失败都不弹 toast(避免联动场景多弹)
  runNode: async (id, opts) => {
    // [BugFix] 等旧运行彻底退出后再启动新的,防止旧运行的 await 返回后覆盖新状态
    await cancelRun(id);

    const silent = !!opts?.silent;
    const p = (async () => {
      try {
        const { nodes, edges } = get();
        // 拓扑排序:拿到需要先跑的上游(不含自己)
        const upstream = getUpstreamNodes(nodes, edges, id);
        const self = nodes.find((n) => n.id === id);
        if (!self) return;

        // 按顺序跑上游里 status !== 'done' 的
        for (const up of upstream) {
          if (up.id === id) continue;
          const upData = up.data as { status?: string };
          if (upData.status === 'done') continue; // 已完成跳过
          if (upData.status === 'running') {
            // [M3] 直接 await 同一个 Promise,不再轮询 store
            const existing = runningPromises.get(up.id);
            if (existing) {
              await existing.catch(() => {}); // 上游失败不阻断,下游会自己报错
            }
            continue;
          }
          // [H2] 联动上游也用 silent,失败只在末端节点弹一次 toast
          await get().runNode(up.id, { silent: true }).catch(() => {});
        }

        // 跑自己
        await executeNode(id, { silent });
      } catch (e) {
        // [BugFix] 兜底(典型:工作流有环,getUpstreamNodes 抛错)。
        // 此前 promise 无 catch,组件 onRun 裸调 → console unhandled rejection,
        // 节点状态不动、无 toast,"点了没反应"。
        const raw = e instanceof Error ? e.message : String(e);
        const msg = raw === CYCLE_ERROR ? t('error.cycle') : raw;
        useFlowStore.getState().updateNodeData(id, { status: 'error', error: msg });
        if (!silent) toast(msg, 'error');
      }
    })();

    runningPromises.set(id, p);
    return p.finally(() => runningPromises.delete(id));
  },

  // [C1+F2] 全图运行:分层拓扑并行调度。
  // 同层节点互不依赖,图片类并发跑(上限 3);视频类由 ensureVideoSlot 统一闸门
  // 自然串行(65s/个),不额外等待。层间等待所有节点 settle(error 不阻塞下一层,
  // 下游运行时自己报"上游无输出")。
  // [BugFix] 层内直跑 executeNode 而非 runNode:调度器已保证上游先行,
  // runNode 的联动重跑会让同层多个下游并发重启同一 error 上游(并发冲突)。
  runAll: async () => {
    const { nodes, edges } = get();
    // 分层拓扑(含环检测,错误放 toast —— 此前 throw 在开头 toast 之前整轮静默中止)
    let layers;
    try {
      layers = topologicalLayers(nodes, edges);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      toast(raw === CYCLE_ERROR ? t('error.cycle') : raw, 'error');
      return;
    }
    const flat = layers.flat();
    const videoCount = flat.filter((n) => VIDEO_NODE_TYPES.has(n.type || '')).length;
    toast(t('toast.runningAll', { count: flat.length }), 'info');
    if (videoCount > 1) {
      toast(t('toast.videoRateLimit', { interval: Math.round(VIDEO_MIN_INTERVAL_MS / 1000) }), 'info');
    }

    // [BugFix] token 机制:每轮 runAll 拿唯一 token,
    // 新一轮 runAll 或 cancelRunAll 会递增 token,旧循环检测到不匹配自动退出
    const myToken = ++runAllToken;
    const IMAGE_NODE_CONCURRENCY = 3;

    for (const layer of layers) {
      if (myToken !== runAllToken) break;
      const todo = layer.filter((n) => (n.data as { status?: string }).status !== 'done');
      // 层内并发:视频节点排队进闸门,图片节点受信号量限制
      await runWithConcurrency(
        todo.map((n) => () => executeNode(n.id)),
        IMAGE_NODE_CONCURRENCY
      );
    }
    if (myToken === runAllToken) toast(t('toast.allComplete'), 'success');
  },

  deleteNode: (id) => {
    // [C3] 取消该节点的运行
    cancelRun(id);
    const { nodes, edges } = get();
    set({
      nodes: nodes.filter((n) => n.id !== id),
      edges: edges.filter((e) => e.source !== id && e.target !== id),
    });
    scheduleAutoSave();
  },

  // 批量删除
  deleteNodes: (ids) => {
    const idSet = new Set(ids);
    for (const id of ids) cancelRun(id);
    const { nodes, edges } = get();
    set({
      nodes: nodes.filter((n) => !idSet.has(n.id)),
      edges: edges.filter((e) => !idSet.has(e.source) && !idSet.has(e.target)),
    });
    toast(t('toast.nodeDeleted', { count: ids.length }), 'info');
    scheduleAutoSave();
  },

  // 批量复制(偏移 40px,重新生成 id)
  duplicateNodes: (ids) => {
    const { nodes, edges } = get();
    const idSet = new Set(ids);
    const oldToNew = new Map<string, string>();
    const newNodes: Node[] = [];
    for (const n of nodes) {
      if (!idSet.has(n.id)) continue;
      const newId = genId(n.type || 'node');
      oldToNew.set(n.id, newId);
      newNodes.push({
        ...n,
        id: newId,
        position: { x: n.position.x + 40, y: n.position.y + 40 },
        data: { ...n.data, status: 'idle', error: undefined },
        selected: false,
      });
    }
    // 复制选中的内部连线
    const newEdges: Edge[] = [];
    for (const e of edges) {
      if (idSet.has(e.source) && idSet.has(e.target)) {
        newEdges.push({
          ...e,
          id: genId('edge'),
          source: oldToNew.get(e.source)!,
          target: oldToNew.get(e.target)!,
          selected: false,
        });
      }
    }
    set({ nodes: [...nodes, ...newNodes], edges: [...edges, ...newEdges] });
    scheduleAutoSave();
  },

  deleteEdge: (id) => {
    set({ edges: get().edges.filter((e) => e.id !== id) });
    scheduleAutoSave();
  },

  // ---------- 项目制 ----------

  createProject: async (name) => {
    // [BugFix] 新建前:取消旧项目的运行 + 冲刷挂起的防抖保存,
    // 防止旧项目的轮询回调/未保存编辑污染新项目
    await cancelAllAndWait();
    await flushAutoSave();
    const id = genId('proj');
    const now = new Date().toISOString();
    const project: Project = {
      id,
      name,
      nodes: [],
      edges: [],
      createdAt: now,
      updatedAt: now,
    };
    await saveProject(project);
    set({
      currentProjectId: id,
      currentProjectName: name,
      nodes: [],
      edges: [],
      saveStatus: 'saved',
    });
    // [C1] 切换项目必须清空 undo 历史,否则 Ctrl+Z 会跨项目污染
    useFlowStore.temporal.getState().clear();
    return id;
  },

  loadProject: async (id) => {
    // [BugFix] 切换前:取消当前项目的运行 + 冲刷挂起的防抖保存。
    // 此前不取消 → 视频轮询后台继续跑(最长 15 分钟),期间 undo/redo 全局被拦、
    // temporal 保持 pause;不冲刷 → 1.5s 防抖窗口内的编辑静默丢失。
    await cancelAllAndWait();
    await flushAutoSave();
    const project = await getProject(id);
    if (!project) return false;
    // [M4] 加载项目时重置所有 running 状态为 idle
    // (视频生成中刷新页面后,轮询已断,节点不该卡在 running)
    const nodes = (project.nodes || []).map((n) => {
      const d = n.data as { status?: string };
      if (d.status === 'running') {
        return { ...n, data: { ...n.data, status: 'idle' as const } };
      }
      return n;
    });
    set({
      currentProjectId: id,
      currentProjectName: project.name,
      nodes,
      edges: project.edges || [],
      saveStatus: 'saved',
    });
    // [C1] 切换项目必须清空 undo 历史
    useFlowStore.temporal.getState().clear();
    return true;
  },

  persistCurrentProject: async () => {
    const { currentProjectId, currentProjectName, nodes, edges } = get();
    if (!currentProjectId) return;
    try {
      // 先读现有项目(保留 createdAt),再更新
      const existing = await getProject(currentProjectId);
      // 缩略图:取画布里第一张生成结果的 cachedUrl(图片优先,视频次之)
      // 不用 html-to-image 那种重依赖,用内容本身的缩略图更直观
      const thumbnail = pickThumbnail(nodes);
      const project: Project = {
        id: currentProjectId,
        name: currentProjectName,
        nodes,
        edges,
        thumbnail: thumbnail || existing?.thumbnail,
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveProject(project);
      set({ saveStatus: 'saved' });
    } catch (e) {
      // [BugFix] IndexedDB 写失败(配额满/隐私模式)此前静默 unhandled rejection,
      // saveStatus 永卡 'saving'。回 idle 并提示用户。
      console.error('[persist] 项目保存失败:', e);
      set({ saveStatus: 'idle' });
      toast(t('toast.saveFailed'), 'error');
    }
  },

  setSaveStatus: (s) => set({ saveStatus: s }),

  clearAll: () => {
    // [C3] 取消所有运行 + [C1] 取消 runAll
    get().cancelRunAll();
    set({ nodes: [], edges: [] });
    // [C1] 清空 undo 历史
    useFlowStore.temporal.getState().clear();
    scheduleAutoSave();
  },

  // 撤销/重做
  // [C3] 运行期间禁用:running 节点 promise 还在跑,回滚 nodes 会和 executeNode 的
  // updateNodeData 写入分叉,redo 时状态错乱
  undo: () => {
    if (runningControllers.size > 0) {
      toast(t('toast.undoBlockedWhileRunning'), 'info');
      return;
    }
    useFlowStore.temporal.getState().undo();
    scheduleAutoSave();
  },
  redo: () => {
    if (runningControllers.size > 0) {
      toast(t('toast.redoBlockedWhileRunning'), 'info');
      return;
    }
    useFlowStore.temporal.getState().redo();
    scheduleAutoSave();
  },

  // [H1] 真正取消节点运行:调内部 cancelRun 设置 cancelled 标志,abort pollVideo
  cancelNode: (id) => {
    cancelRun(id);
  },

  // [C1] 取消 runAll:递增 token 让循环退出 + 取消所有正在跑的节点
  cancelRunAll: () => {
    // cancelAllAndWait 含同样的取消逻辑,这里不等退出(fire-and-forget)
    void cancelAllAndWait();
  },

  // [MEDIUM] 断开节点所有连线(走 action 触发 autosave)
  disconnectNode: (id) => {
    set({ edges: get().edges.filter((e) => e.source !== id && e.target !== id) });
    scheduleAutoSave();
  },

  // [F6] 插入子图模板:全部节点重新生成 id(避免与画布冲突),内部连线按映射重建;
  // 整体平移让模板包围盒中心落在给定中心点;节点状态重置为 idle
  insertTemplate: (tplNodes, tplEdges, center) => {
    const { nodes, edges } = get();
    if (tplNodes.length === 0) return;

    // 包围盒 → 平移量
    const xs = tplNodes.map((n) => n.position.x);
    const ys = tplNodes.map((n) => n.position.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const dx = center.x - (minX + maxX) / 2;
    const dy = center.y - (minY + maxY) / 2;

    const oldToNew = new Map<string, string>();
    const newNodes: Node[] = tplNodes.map((n) => {
      const newId = genId(n.type || 'node');
      oldToNew.set(n.id, newId);
      return {
        ...n,
        id: newId,
        position: { x: n.position.x + dx, y: n.position.y + dy },
        data: { ...n.data, status: 'idle' as const, error: undefined },
        selected: false,
      };
    });
    const newEdges: Edge[] = tplEdges
      .filter((e) => oldToNew.has(e.source) && oldToNew.has(e.target))
      .map((e) => ({
        ...e,
        id: genId('edge'),
        source: oldToNew.get(e.source)!,
        target: oldToNew.get(e.target)!,
        selected: false,
      }));
    set({ nodes: [...nodes, ...newNodes], edges: [...edges, ...newEdges] });
    scheduleAutoSave();
  },
}),
    {
      // [H2] 只剥离 running 期间的瞬态(progress),保留 done/error 等真实状态
      // [H3-fix] 无 running 节点时必须复用 state.nodes 原数组引用:
      // 此前无条件 .map 生成新数组,引用判等永远 false → saveStatus 等与节点无关的 set
      // 也全量入栈(每次击键产生 2 条历史),且 undo 时被自身 scheduleAutoSave 的
      // saveStatus 入栈瞬间中和 + futureStates 被清空 → 撤销/重做表现为完全失效
      partialize: (state) => {
        const hasRunning = state.nodes.some((n) => (n.data as { status?: string }).status === 'running');
        if (!hasRunning) return { nodes: state.nodes, edges: state.edges };
        return {
          nodes: state.nodes.map((n) => {
            const d = n.data as { status?: string; progress?: number };
            // running 期间不入栈(避免 pollVideo 进度变化污染历史)
            return d.status === 'running'
              ? { ...n, data: { ...n.data, status: 'idle' as const, progress: undefined } }
              : n;
          }),
          edges: state.edges,
        };
      },
      limit: 50,
      // [H3] 引用比较替代 JSON.stringify:applyNodeChanges/updateNodeData 都返回新数组
      // 只有 nodes/edges 引用变了才算新状态,避免每次按键全量序列化
      equality: (pastState, currentState) =>
        pastState.nodes === currentState.nodes && pastState.edges === currentState.edges,
    }
  )
);

// ---------- 执行单个节点(内部) ----------

async function executeNode(id: string, opts?: { silent?: boolean }): Promise<void> {
  const { nodes, edges, updateNodeData } = useFlowStore.getState();
  const target = nodes.find((n) => n.id === id);
  if (!target) return;
  const nodeType = target.type;
  const settings = useSettings.getState().settings;
  const silent = !!opts?.silent;

  // [BugFix] 快照项目 ID:cacheUrl 用这个值而不是运行时读 getState(),
  // 防止 await 期间用户切换项目导致缓存写入错误的项目(跨项目污染)
  const projectIdSnapshot = useFlowStore.getState().currentProjectId || undefined;

  // [C3] 注册取消控制器:置 cancelled 标志 + abort 在途网络请求
  // [C3-fix] 此前只置标志,CANCEL 后在途 fetch(最长 100s×3 次重试)继续跑完,
  // 节点要等旧请求结束才恢复 idle,看起来像"卡死"。
  let cancelled = false;
  const ac = new AbortController();
  const cancel = () => {
    cancelled = true;
    ac.abort();
  };
  runningControllers.set(id, cancel);
  const signal = ac.signal;

  // [H2] 运行期间暂停 undo 历史跟踪:进度轮询/状态变更不入栈
  // (此前靠 partialize 剥离 running 瞬态,但 .map 破坏引用判等,进度 tick 照样全量入栈,
  //  一次视频轮询就能把编辑历史挤出 limit,undo 表现为"撤不动")
  useFlowStore.temporal.getState().pause();

  // 清理函数:无论正常/异常都移除控制器
  const cleanup = () => {
    runningControllers.delete(id);
    // 所有运行结束后恢复历史跟踪(并发运行以最后一个结束为准)
    if (runningControllers.size === 0) useFlowStore.temporal.getState().resume();
  };

  updateNodeData(id, { status: 'running', error: undefined });
  try {
    if (cancelled) return;

    // 1. 文本节点
    if (nodeType === 'text') {
      const d = target.data as {
        text?: string;
        enhance?: boolean;
        targetType?: string;
        outputChinese?: boolean;
      };
      const text = d.text || '';
      if (!text) throw new Error(t('node.emptyText'));
      // 结构化扩写:按 targetType 选模板 + 按语言选输出语言
      if (d.enhance) {
        const targetType = resolveTargetType(d.targetType || 'auto', nodes, edges, id);
        const language = d.outputChinese ? 'zh' : 'en' as const;
        const systemPrompt = buildEnhanceSystemPrompt(targetType, language);

        // 单次调用:扩写结果直接是用户选定语言的 prompt,写进 text 传下游
        const expanded = await callText(text, systemPrompt, signal);
        if (cancelled) return;
        updateNodeData(id, { text: expanded, status: 'done' });
        return;
      }
      updateNodeData(id, { status: 'done' });
      return;
    }

    // 2. 文生图 / 图生图
    if (nodeType === 'textToImage' || nodeType === 'imageToImage') {
      const upstream = collectUpstreamOutputs(nodes, edges, id);
      const d = target.data as { prompt?: string; size?: string; count?: number };
      // 自动拼接:未被 @ 引用的上游文本 + 用户手输 prompt(而非二选一丢弃)
      const rawPrompt = d.prompt || '';
      const autoText = collectAutoTexts(rawPrompt, nodes, edges, id);

      const mode = nodeType === 'imageToImage' ? 'image-to-image' : 'text-to-image';

      // @引用解析:先只解析 rawPrompt(用户手输部分),避免 autoText 里的字面 {@xxx} 被误解析
      let inputImages: string[] | undefined;
      let resolvedRaw = rawPrompt;
      if (nodeType === 'imageToImage') {
        const { resolvedPrompt, referencedImages } = resolveMentions(rawPrompt, nodes, edges, id);
        resolvedRaw = resolvedPrompt;
        inputImages = referencedImages.length > 0 ? referencedImages : upstream.images;
        if (inputImages.length === 0) {
          throw new Error(t('error.imageToImageNoInput'));
        }
      }

      // autoText 在 resolveMentions 之后拼接,确保不被 mention 正则扫描
      const prompt = [autoText, resolvedRaw].filter(Boolean).join(' ');
      if (!prompt) throw new Error(t('error.missingPrompt'));

      const size = d.size || settings.defaultImageSize;
      // [F1] 批量生图:一次并发 N 张(Agnes images API 无可靠的 n 参数,前端并发等价)。
      // 部分失败容忍:成功几张算几张,全部失败才报错。
      // 注:每次调用各自带一次翻译(route 内),温度 0 幂等,仅多花翻译开销。
      const count = Math.min(Math.max(d.count ?? 1, 1), 4);
      const settled = await Promise.allSettled(
        Array.from({ length: count }, () => callImage(mode, prompt, size, inputImages, signal))
      );
      if (cancelled) return;
      const urls = settled
        .filter((r): r is PromiseFulfilledResult<{ urls: string[] }> => r.status === 'fulfilled')
        .map((r) => r.value.urls[0])
        .filter((u): u is string => !!u);
      if (urls.length === 0) {
        const firstRejected = settled.find((r) => r.status === 'rejected');
        throw firstRejected && firstRejected.status === 'rejected' && firstRejected.reason instanceof Error
          ? firstRejected.reason
          : new Error(t('error.noImageUrl'));
      }
      // 全部缓存(并行,失败回退原 URL)
      const cachedList = await Promise.all(urls.map((u) => cacheUrl(u, 'image', prompt, projectIdSnapshot)));
      if (cancelled) return;
      const gallery = urls.map((u, i) => ({ url: u, cached: cachedList[i] }));
      updateNodeData(id, {
        resultUrl: gallery[0].url,
        cachedUrl: gallery[0].cached,
        gallery,
        status: 'done',
      });
      return;
    }

    // 3. 视频类节点
    if (['textToVideo', 'imageToVideo', 'multiImageVideo', 'keyframe'].includes(nodeType || '')) {
      const upstream = collectUpstreamOutputs(nodes, edges, id);
      const d = target.data as {
        prompt?: string; numFrames?: number; frameRate?: number;   // v2.0 旧字段(存量项目兼容)
        width?: number; height?: number; negativePrompt?: string;
        seconds?: string; aspectRatio?: string;                    // [2026-10-22] 2.5 schema
        seed?: number;
        videoId?: string; resultUrl?: string;        // [F3] 断点恢复用
        slotWaitSec?: number;                        // [F8] RPM 队列倒计时(瞬态)
      };
      // 自动拼接:未被 @ 引用的上游文本 + 用户手输 prompt(而非二选一丢弃)
      const rawPrompt = d.prompt || '';
      const autoText = collectAutoTexts(rawPrompt, nodes, edges, id);

      // [2026-10-22] 2.5 schema 参数(seconds/aspect_ratio/seed);v2.0 旧字段仅存量节点带值才透传(自定义网关用)
      const common = {
        seconds: d.seconds ?? settings.defaultVideoSeconds,
        aspectRatio: d.aspectRatio ?? settings.defaultVideoAspectRatio,
        ...(d.seed != null ? { seed: d.seed } : {}),
        ...(d.numFrames != null ? { numFrames: d.numFrames } : {}),
        ...(d.frameRate != null ? { frameRate: d.frameRate } : {}),
        ...(d.width != null ? { width: d.width } : {}),
        ...(d.height != null ? { height: d.height } : {}),
        ...(d.negativePrompt ? { negativePrompt: d.negativePrompt } : {}),
      };

      // 先只解析 rawPrompt(用户手输部分),避免 autoText 里的字面 {@xxx} 被误解析
      let resolvedRaw = rawPrompt;
      let referencedImages: string[] = [];
      if (nodeType === 'textToVideo') {
        resolvedRaw = resolveMentions(rawPrompt, nodes, edges, id).resolvedPrompt;
      } else if (nodeType === 'imageToVideo') {
        const r = resolveMentions(rawPrompt, nodes, edges, id);
        resolvedRaw = r.resolvedPrompt;
        referencedImages = r.referencedImages;
      } else {
        const r = resolveMentions(rawPrompt, nodes, edges, id);
        resolvedRaw = r.resolvedPrompt;
        referencedImages = r.referencedImages;
      }

      // autoText 在 resolveMentions 之后拼接,确保不被 mention 正则扫描
      const prompt = [autoText, resolvedRaw].filter(Boolean).join(' ').trim();
      if (!prompt) throw new Error(t('error.missingPrompt'));

      let createBody: Record<string, unknown>;
      if (nodeType === 'textToVideo') {
        createBody = { mode: 'text', prompt, ...common };
      } else if (nodeType === 'imageToVideo') {
        const img = referencedImages[0] || upstream.images[0];
        if (!img) throw new Error(t('error.imageToVideoNoInput'));
        createBody = { mode: 'image', prompt, imageUrl: img, ...common };
      } else {
        const imgs = referencedImages.length > 0 ? referencedImages : upstream.images;
        if (imgs.length === 0) throw new Error(t('error.multiImageNoInput'));
        createBody = {
          mode: nodeType === 'keyframe' ? 'keyframe' : 'multi',
          prompt,
          imageUrls: imgs,
          ...common,
        };
      }

      // [F3] 断点恢复:已有 videoId 且无结果 → 先查旧任务状态,不重复创建。
      // Agnes 视频 RPM≈1/分钟,刷新页面后重跑等于白丢一个任务名额(旧的还在云端排队)。
      // 三种情况:completed → 直接取 URL 完成;仍在跑 → 续接轮询;
      // failed/查询失败 → 落到下面正常新建。
      let videoId: string | undefined;
      if (d.videoId && !d.resultUrl) {
        try {
          const st = await callVideoStatus(d.videoId, signal);
          if (cancelled) return;
          if (st.status === 'completed' && st.url) {
            const cachedDone = await cacheUrl(st.url, 'video', prompt, projectIdSnapshot);
            if (cancelled) return;
            updateNodeData(id, { resultUrl: st.url, cachedUrl: cachedDone, status: 'done', progress: 100 });
            return;
          }
          if (st.status !== 'failed') {
            videoId = d.videoId; // 排队/生成中:续接轮询
            updateNodeData(id, { videoId, progress: typeof st.progress === 'number' ? st.progress : 0 });
          }
        } catch {
          // 查询失败(网络抖动/任务已过期):走新建,不阻断
        }
      }

      if (!videoId) {
        // [C1+F2] 视频 RPM 统一闸门:所有创建路径共享 65s 间隔(可被取消中断等待)
        // [F8] 等待期间把剩余秒数写进节点(VideoNodeBase 显示倒计时),拿到槽位归零
        await ensureVideoSlot(
          () => cancelled,
          (remain) => updateNodeData(id, { slotWaitSec: remain > 0 ? Math.ceil(remain / 1000) : undefined })
        );
        if (cancelled) return;
        const created = await callVideoCreate(createBody, signal);
        if (cancelled) return;
        videoId = created.videoId || created.id;
        if (!videoId) throw new Error(t('error.videoCreateFailed'));
        updateNodeData(id, { videoId, progress: 0 });
      }

      // [C3+M10] 轮询:指数退避 + 取消检查
      const result = await pollVideo(videoId, id, () => cancelled, signal);
      if (cancelled) return;
      if (!result.url) throw new Error(t('error.videoNoUrl'));
      const cached = await cacheUrl(result.url, 'video', prompt, projectIdSnapshot);
      if (cancelled) return;
      updateNodeData(id, { resultUrl: result.url, cachedUrl: cached, status: 'done', progress: 100 });
      return;
    }

    // 4. 预览节点
    if (nodeType === 'imagePreview' || nodeType === 'videoPreview') {
      const upstream = collectUpstreamOutputs(nodes, edges, id);
      if (nodeType === 'imagePreview') {
        const url = upstream.images[0];
        if (!url) throw new Error(t('error.previewNoImage'));
        const cached = await cacheUrl(url, 'image', undefined, projectIdSnapshot);
        if (cancelled) return;
        updateNodeData(id, { imageUrl: url, cachedUrl: cached, status: 'done' });
      } else {
        const url = upstream.videos[0] || upstream.images[0];
        if (!url) throw new Error(t('error.videoPreviewNoInput'));
        const cached = await cacheUrl(url, 'video', undefined, projectIdSnapshot);
        if (cancelled) return;
        updateNodeData(id, { videoUrl: url, cachedUrl: cached, status: 'done' });
      }
      return;
    }

    updateNodeData(id, { status: 'done' });
  } catch (e: unknown) {
    // [C3-fix] 取消路径不记录错误:abort 引发的 AbortError/取消 throw
    // 不是真实失败,finally 里统一重置 idle
    if (cancelled) return;
    const raw = e instanceof Error ? e.message : String(e);
    const msg = raw === CYCLE_ERROR ? t('error.cycle') : raw;
    updateNodeData(id, { status: 'error', error: msg });
    // [H2/M8] silent 时不弹 toast(联动上游失败只在末端节点报一次)
    if (!silent) toast(msg, 'error');
  } finally {
    // [BugFix] cancelled 早返回(try 块内的 if (cancelled) return)跳过 catch,
    // 节点会卡在 status:'running'。这里兜底:被取消的节点重置为 idle。
    if (cancelled) {
      updateNodeData(id, { status: 'idle', progress: undefined });
    }
    cleanup();
  }
}

// ---------- 辅助函数 ----------

// resolveTargetType / resolveMentions / collectAutoTexts 已提取到 lib/prompt-resolve.ts(便于单测)

// 从画布节点里挑一个缩略图 URL(图片优先,视频次之,用于 Dashboard 卡片)
function pickThumbnail(nodes: Node[]): string | undefined {
  // 优先:图片类节点的 cachedUrl
  const imageTypes = new Set(['textToImage', 'imageToImage', 'imagePreview']);
  for (const n of nodes) {
    if (imageTypes.has(n.type || '')) {
      const d = n.data as { cachedUrl?: string };
      if (d.cachedUrl) return d.cachedUrl;
    }
  }
  // 次选:视频类节点的 cachedUrl
  const videoTypes = new Set(['textToVideo', 'imageToVideo', 'multiImageVideo', 'keyframe', 'videoPreview']);
  for (const n of nodes) {
    if (videoTypes.has(n.type || '')) {
      const d = n.data as { cachedUrl?: string };
      if (d.cachedUrl) return d.cachedUrl;
    }
  }
  return undefined;
}

// 取消某节点的运行
// [BugFix] cancelRun 现在返回旧运行的 Promise,让调用方可以等它彻底退出。
// 旧代码只设 cancelled 标志不等旧 promise 结束,新运行立即启动,
// 旧运行从 await 返回后可能写入旧结果覆盖新运行的状态。
function cancelRun(id: string): Promise<void> {
  const c = runningControllers.get(id);
  if (c) {
    c();
    runningControllers.delete(id);
  }
  // 等旧 promise 退出(可能还卡在网络 await 中,设了 cancelled 后会 early return)
  const p = runningPromises.get(id);
  return p ? p.catch(() => {}) : Promise.resolve();
}

// [C3+M10] 视频轮询:指数退避(2→4→8→封顶30秒)+ 取消检查
// [Robust] 单次状态查询失败容错:连续失败累计 5 次才判定任务失败,
// 避免偶发网络抖动直接终止整个轮询(callVideoStatus 内层已有 1 次重试)
async function pollVideo(
  videoId: string,
  nodeId: string,
  isCancelled: () => boolean,
  signal?: AbortSignal
): Promise<{ url?: string }> {
  const deadline = Date.now() + 900000; // 15 分钟
  let interval = 2000;
  const update = useFlowStore.getState().updateNodeData;
  let consecutiveErrors = 0; // [Robust] 连续错误计数
  const MAX_CONSECUTIVE_ERRORS = 5;

  while (Date.now() < deadline) {
    if (isCancelled()) throw new Error(t('toast.runCancelled'));
    await new Promise((r) => setTimeout(r, interval));
    if (isCancelled()) throw new Error(t('toast.runCancelled'));

    let st: { status: string; progress?: number; url?: string; error?: string };
    try {
      st = await callVideoStatus(videoId, signal);
      consecutiveErrors = 0; // 成功一次就清零
    } catch (err) {
      // abort 引发的失败 = 取消,不要当成查询失败重试
      if (isCancelled()) throw new Error(t('toast.runCancelled'));
      consecutiveErrors++;
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        // 连续 5 次失败,判定任务真挂了
        throw err;
      }
      // 否则跳过这次,继续下一轮轮询(不更新 progress,避免 UI 抖动)
      continue;
    }
    update(nodeId, { progress: typeof st.progress === 'number' ? st.progress : 0 });

    if (st.status === 'completed') return { url: st.url };
    if (st.status === 'failed') throw new Error(st.error || t('error.videoFailed'));

    // 指数退避,封顶 30 秒
    interval = Math.min(interval * 1.5, 30000);
  }
  throw new Error(t('toast.videoTimeout'));
}

// 拓扑排序(给 runAll 用),导出供单元测试
export function topologicalSort(nodes: Node[], edges: Edge[]): Node[] {
  const indeg = new Map<string, number>();
  for (const n of nodes) indeg.set(n.id, 0);
  for (const e of edges) {
    if (indeg.has(e.target)) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  }
  const queue = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const result: string[] = [];
  const visited = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    result.push(id);
    for (const e of edges) {
      if (e.source === id && indeg.has(e.target)) {
        indeg.set(e.target, (indeg.get(e.target) ?? 0) - 1);
        if ((indeg.get(e.target) ?? 0) <= 0 && !visited.has(e.target)) queue.push(e.target);
      }
    }
  }
  // 处理孤立节点(没连线的);检测环路(有入度但永不归零的节点 = 环上节点)
  const unvisited = nodes.filter((n) => !visited.has(n.id));
  if (unvisited.length > 0) {
    // 区分:孤立节点(无连线)正常加入;有连线但卡住 = 存在环
    const hasEdges = unvisited.some((n) => edges.some((e) => e.source === n.id || e.target === n.id));
    if (hasEdges) {
      throw new Error(CYCLE_ERROR);
    }
    for (const n of unvisited) result.push(n.id);
  }
  const map = new Map(nodes.map((n) => [n.id, n]));
  return result.map((id) => map.get(id)!).filter(Boolean);
}

export { getUpstreamNodes };

