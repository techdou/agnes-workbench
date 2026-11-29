// 全局设置 store —— API Key、语言、生成默认值、外观偏好
// 持久化到 IndexedDB(通过 idb-keyval),容量充足
// 语言相关导出给 i18n.ts 用,避免循环依赖

'use client';

import { create } from 'zustand';
import { get as idbGet, set as idbSet } from 'idb-keyval';
import { settingsStore, SETTINGS_KEY } from './db';

// ---------- 类型 ----------

export type Language = 'zh' | 'en';
export type Theme = 'dark' | 'light';

export interface AppSettings {
  // API
  apiKey: string; // 留空则用 .env 的 AGNES_API_KEY
  baseUrl: string; // 留空则用默认
  // 模型名(留空用默认值,支持自定义填入服务商 update 后的新模型)
  textModel: string;
  imageModel: string;
  videoModel: string;
  // 生成默认值
  defaultImageSize: string;
  // [2026-10-22] 视频迁移 2.5 schema:帧数/帧率/宽高 → 秒数/宽高比
  // (旧字段 defaultVideoFrames/Fps/Width/Height 在存量 IndexedDB 里存在但不再读取)
  defaultVideoSeconds: string;
  defaultVideoAspectRatio: string;
  autoTranslate: boolean;
  // 外观
  theme: Theme;
  animations: boolean;
  // 语言
  language: Language;
}

export const DEFAULT_SETTINGS: AppSettings = {
  apiKey: '',
  baseUrl: '',
  // 模型默认值与 lib/agnes.ts 保持同步(2026-09-21 升级新一代,均实测免费可调)
  textModel: 'agnes-3.0-flash',
  imageModel: 'agnes-image-2.5-flash',
  // [BugFix 2026-11-29] videoModel 漏改:10-22 视频迁移只改了 lib/agnes.ts 的 DEFAULT_VIDEO_MODEL,
  // 这里的 DEFAULT_SETTINGS.videoModel 仍留 v2.0(上游已下线)。store 只在值非空时透传(store.ts:48),
  // UI 路径恒发 v2.0 → 上游 get_channel_failed;此前 curl 冒烟未带 videoModel,恰好绕开该路径未暴露。
  videoModel: 'agnes-video-2.5-flash',
  defaultImageSize: '1024x768',
  defaultVideoSeconds: '5',
  defaultVideoAspectRatio: '16:9',
  autoTranslate: true,
  theme: 'dark',
  animations: true,
  language: 'zh',
};

// ---------- 语言订阅(i18n.ts 用 useSyncExternalStore 订阅) ----------

let currentLanguage: Language = 'zh';
const listeners = new Set<() => void>();

export function getLanguage(): Language {
  return currentLanguage;
}

export function subscribeLanguage(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function notifyLanguageChange() {
  for (const cb of listeners) cb();
}

// ---------- Settings Store ----------

interface SettingsState {
  settings: AppSettings;
  loaded: boolean; // IndexedDB 异步加载完成
  update: (patch: Partial<AppSettings>) => void;
  load: () => Promise<void>;
}

export const useSettings = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,

  update: (patch) => {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    // 语言变更要通知 i18n 订阅者
    if (patch.language && patch.language !== currentLanguage) {
      currentLanguage = patch.language;
      notifyLanguageChange();
    }
    // 主题变更同步到 DOM + localStorage(给首屏内联脚本快速读取,避免 FOUC)
    if (patch.theme && typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', patch.theme);
      try { localStorage.setItem('phosphor-theme', patch.theme); } catch { /* ignore */ }
    }
    // 持久化(防抖不必要,设置变更频率低)
    if (get().loaded) {
      idbSet(SETTINGS_KEY, next, settingsStore).catch(() => {});
    }
  },

  load: async () => {
    try {
      const saved = (await idbGet(SETTINGS_KEY, settingsStore)) as AppSettings | undefined;
      if (saved) {
        // [BugFix 2026-11-29] merge 后过 migrateLegacyDefaults:存量用户的 IndexedDB 里
        // 可能存着已下线的 agnes-video-v2.0,merge 会用旧值覆盖新默认值,
        // 一次性迁移到当前默认(官方上游),自定义网关用户不受影响
        const merged = migrateLegacyDefaults({ ...DEFAULT_SETTINGS, ...saved });
        set({ settings: merged, loaded: true });
        currentLanguage = merged.language;
        notifyLanguageChange();
        if (typeof document !== 'undefined') {
          document.documentElement.setAttribute('data-theme', merged.theme);
          // 同步写 localStorage,给下次首屏的内联脚本快速读取
          try { localStorage.setItem('phosphor-theme', merged.theme); } catch { /* ignore */ }
        }
        return;
      }
    } catch {
      /* IndexedDB 读取失败,用默认值 */
    }
    set({ loaded: true });
  },
}));

// ---------- 存量设置迁移 ----------
// [BugFix 2026-11-29] 只改 DEFAULT_SETTINGS 只救新用户:升级前保存过设置的用户,
// IndexedDB 里 videoModel 存着已下线的 agnes-video-v2.0,merge 用旧值覆盖新默认值,
// UI 仍会发已下线模型(get_channel_failed)。
// 迁移条件:仅当 baseUrl 指向官方上游(空/官方域名)时迁 —— 自定义网关用户可能
// 显式选了 v2.0 且那边模型仍可用,不越权代改。
// 导出纯函数供测试与未来同类迁移复用。
const OFFICIAL_BASE_URLS = ['', 'https://apihub.agnes-ai.com', 'https://apihub.agnes-ai.com/v1'];

function normalizeBaseUrl(u: string | undefined): string {
  return (u ?? '').trim().replace(/\/+$/, '');
}

export function migrateLegacyDefaults(s: AppSettings): AppSettings {
  if (
    s.videoModel === 'agnes-video-v2.0' &&
    OFFICIAL_BASE_URLS.includes(normalizeBaseUrl(s.baseUrl))
  ) {
    return { ...s, videoModel: DEFAULT_SETTINGS.videoModel };
  }
  return s;
}

// 注:服务端 API key 的读取在 route 层(请求头 X-Agnes-Key / env 兜底),
// 客户端 bundle 读不到 process.env.AGNES_API_KEY(Next 只注入 NEXT_PUBLIC_ 前缀),
// 此前这里的 getApiKey/getBaseUrl 是无效死代码,已删除。
