'use client';

// 设置弹窗 —— API / 模型 / 生成参数 / 外观 / 语言 五个 tab
// API Key + 模型/生成参数:服务端持久(走 /api/settings)
// 外观 + 语言:客户端持久(localStorage)
import { useState, useEffect } from 'react';
import { useSettings, type Language, type Theme } from '@/lib/settings';
import { useTranslation } from '@/lib/i18n';

interface SettingsModalProps {
  onClose: () => void;
}

type Tab = 'api' | 'models' | 'generation' | 'appearance' | 'language' | 'storage';

const TABS: { key: Tab; icon: string; labelKey: string }[] = [
  { key: 'api', icon: '🔑', labelKey: 'settings.tab.api' },
  { key: 'models', icon: '◇', labelKey: 'settings.tab.models' },
  { key: 'generation', icon: '⚙', labelKey: 'settings.tab.generation' },
  { key: 'appearance', icon: '◐', labelKey: 'settings.tab.appearance' },
  { key: 'language', icon: '言', labelKey: 'settings.tab.language' },
  { key: 'storage', icon: '◈', labelKey: 'settings.tab.storage' },
];

export function SettingsModal({ onClose }: SettingsModalProps) {
  const t = useTranslation();
  const settings = useSettings((s) => s.settings);
  const update = useSettings((s) => s.update);
  const [tab, setTab] = useState<Tab>('api');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-2 sm:p-4"
      style={{ background: 'rgba(10,14,20,0.75)', backdropFilter: 'blur(12px)' }}
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border shadow-2xl sm:max-h-[80vh] sm:flex-row"
        style={{ borderColor: 'var(--c-line)', background: 'var(--c-ink)', animation: 'fade-up 0.2s ease-out' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* tab 栏:桌面左侧纵向,移动端顶部横向滚动 */}
        <nav
          className="flex shrink-0 gap-0 overflow-x-auto border-b py-2 scrollbar-hide sm:w-40 sm:flex-col sm:overflow-visible sm:border-b-0 sm:border-r sm:py-4"
          style={{ borderColor: 'var(--c-edge)', background: 'color-mix(in srgb, var(--c-void) 50%, transparent)' }}
        >
          <h2 className="hidden shrink-0 px-4 pb-4 font-[family-name:var(--font-display)] text-[14px] font-semibold sm:block" style={{ color: 'var(--c-text)' }}>
            {t('settings.title')}
          </h2>
          {TABS.map((tb) => (
            <button
              key={tb.key}
              onClick={() => setTab(tb.key)}
              className="flex shrink-0 items-center gap-2.5 border-b-2 px-4 py-2 text-left font-mono text-[11px] transition-colors sm:border-b-0 sm:border-l-2"
              style={{
                borderColor: tab === tb.key ? 'var(--c-amber)' : 'transparent',
                color: tab === tb.key ? 'var(--c-amber)' : 'var(--c-text-dim)',
                background: tab === tb.key ? 'color-mix(in srgb, var(--c-amber) 8%, transparent)' : 'transparent',
              }}
            >
              <span className="w-4 text-center text-[12px]">{tb.icon}</span>
              <span className="whitespace-nowrap">{t(tb.labelKey)}</span>
            </button>
          ))}
        </nav>

        {/* 右侧内容 */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {tab === 'api' && <ApiTab t={t} />}
          {tab === 'models' && <ModelsTab settings={settings} update={update} t={t} />}
          {tab === 'generation' && <GenTab settings={settings} update={update} t={t} />}
          {tab === 'appearance' && <AppearanceTab settings={settings} update={update} t={t} />}
          {tab === 'language' && <LanguageTab settings={settings} update={update} t={t} />}
          {tab === 'storage' && <StorageTab t={t} />}
        </div>

        <button
          onClick={onClose}
          className="touch-target-44 absolute right-3 top-3 flex items-center justify-center rounded p-1 font-mono text-sm transition-colors hover:bg-white/5 sm:right-4 sm:top-4"
          style={{ color: 'var(--c-text-faint)' }}
          aria-label={t('common.close')}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

// ---------- 通用控件 ----------

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="mb-5">
      <label className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.15em]" style={{ color: 'var(--c-text-faint)' }}>
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 font-mono text-[9px]" style={{ color: 'var(--c-text-ghost)' }}>{hint}</p>}
    </div>
  );
}

const inputClass = 'w-full rounded border px-3 py-2 font-mono text-[13px] transition-colors focus:outline-none';
const inputStyle = { borderColor: 'var(--c-line)', background: 'var(--c-void)', color: 'var(--c-text)' };

// ---------- Tab 内容 ----------

function ApiTab({ t }: { t: ReturnType<typeof useTranslation> }) {
  const settings = useSettings((s) => s.settings);
  const apiKeyState = useSettings((s) => s.apiKeyState);
  const update = useSettings((s) => s.update);
  const updateApiKey = useSettings((s) => s.updateApiKey);
  const updateServer = useSettings((s) => s.updateServer);

  const [keyDraft, setKeyDraft] = useState('');
  const [keySaved, setKeySaved] = useState(false);
  const [baseUrlSaved, setBaseUrlSaved] = useState(false);
  // [M3] 测试结果分四档:ok(200)/ partial(401|403|429|503,地址通但 key/限流问题)/ fail(其他)/ testing
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'ok' | 'partial' | 'fail'>('idle');
  const [testError, setTestError] = useState<string | null>(null);
  const [partialMsg, setPartialMsg] = useState<string>('');

  async function saveKey() {
    if (!keyDraft.trim()) return;
    try {
      await updateApiKey(keyDraft.trim());
      setKeyDraft('');
      setKeySaved(true);
      setTimeout(() => setKeySaved(false), 2000);
    } catch { /* ignore */ }
  }

  async function clearKey() {
    await updateApiKey('');
    setKeySaved(true);
    setTimeout(() => setKeySaved(false), 2000);
  }

  async function saveBaseUrl() {
    try {
      await updateServer({ baseUrl: settings.baseUrl });
      setBaseUrlSaved(true);
      setTimeout(() => setBaseUrlSaved(false), 2000);
    } catch { /* ignore */ }
  }

  async function testConnection() {
    setTestStatus('testing');
    setTestError(null);
    setPartialMsg('');
    try {
      const body: Record<string, unknown> = { prompt: 'Hi', maxTokens: 5 };
      if (settings.baseUrl) body.baseUrl = settings.baseUrl;
      if (settings.textModel) body.textModel = settings.textModel;
      const resp = await fetch('/api/agnes/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (resp.ok) {
        // 200 = 完全正常
        setTestStatus('ok');
      } else if (resp.status === 401 || resp.status === 403) {
        // 鉴权失败:地址能连通,但 key 错/无权限
        setTestStatus('partial');
        setPartialMsg(t('settings.api.testOkNoKey'));
      } else if (resp.status === 429 || resp.status === 503) {
        // 限流/过载:地址+key 都能连通,只是暂时忙
        setTestStatus('partial');
        setPartialMsg(t('settings.api.testOkRateLimited'));
      } else {
        const err = await resp.json().catch(() => ({}));
        setTestStatus('fail');
        setTestError(err.error || `HTTP ${resp.status}`);
      }
    } catch (e: unknown) {
      setTestStatus('fail');
      setTestError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div>
      <Field label={t('settings.api.key')} hint={t('settings.api.keyHint')}>
        <div className="flex gap-2">
          <input
            type="password"
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') saveKey(); }}
            placeholder={
              apiKeyState.hasApiKey
                ? `已设置 ${apiKeyState.apiKeyHint}(输入新值覆盖)`
                : 'sk-...'
            }
            className={inputClass}
            style={inputStyle}
          />
          <button
            onClick={saveKey}
            disabled={!keyDraft.trim()}
            className="shrink-0 rounded border px-3 py-2 font-mono text-[10px] tracking-wider transition-colors disabled:opacity-30"
            style={{ borderColor: 'var(--c-phosphor)', color: 'var(--c-phosphor)' }}
          >
            SAVE
          </button>
        </div>
        {apiKeyState.hasApiKey && (
          <div className="mt-2 flex items-center gap-3">
            <span className="font-mono text-[10px]" style={{ color: 'var(--c-phosphor)' }}>
              ✓ {apiKeyState.apiKeyHint}
            </span>
            <button
              onClick={clearKey}
              className="font-mono text-[10px] underline"
              style={{ color: 'var(--c-rust)' }}
            >
              {t('common.clear')}
            </button>
          </div>
        )}
        {keySaved && (
          <span className="mt-1 block font-mono text-[10px]" style={{ color: 'var(--c-phosphor)' }}>
            ✓ {t('common.saved')}
          </span>
        )}
      </Field>

      <Field label={t('settings.api.baseUrl')}>
        <div className="flex gap-2">
          <input
            type="text"
            value={settings.baseUrl}
            onChange={(e) => update({ baseUrl: e.target.value })}
            placeholder="https://apihub.agnes-ai.com"
            className={inputClass}
            style={inputStyle}
          />
          <button
            onClick={saveBaseUrl}
            className="shrink-0 rounded border px-3 py-2 font-mono text-[10px] tracking-wider transition-colors"
            style={{ borderColor: 'var(--c-phosphor)', color: 'var(--c-phosphor)' }}
          >
            SAVE
          </button>
        </div>
        {baseUrlSaved && (
          <span className="mt-1 block font-mono text-[10px]" style={{ color: 'var(--c-phosphor)' }}>
            ✓ {t('common.saved')}
          </span>
        )}
      </Field>

      <button
        onClick={testConnection}
        disabled={testStatus === 'testing'}
        className="rounded border px-4 py-2 font-mono text-[11px] tracking-wider transition-colors disabled:opacity-50"
        style={{ borderColor: 'var(--c-phosphor)', color: 'var(--c-phosphor)' }}
      >
        {testStatus === 'testing' ? t('settings.api.testing') : t('settings.api.test')}
      </button>
      {testStatus === 'ok' && (
        <span className="ml-3 font-mono text-[11px]" style={{ color: 'var(--c-phosphor)' }}>✓ {t('settings.api.testOk')}</span>
      )}
      {testStatus === 'partial' && (
        <span className="ml-3 font-mono text-[11px]" style={{ color: 'var(--c-amber)' }}>◐ {partialMsg}</span>
      )}
      {testStatus === 'fail' && (
        <div className="ml-3">
          <span className="font-mono text-[11px]" style={{ color: 'var(--c-rust)' }}>✕ {t('settings.api.testFail')}</span>
          {testError && (
            <p className="mt-1 max-w-xs font-mono text-[9px] leading-relaxed" style={{ color: 'var(--c-text-ghost)' }}>
              {testError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const SIZES = ['1024x768', '1024x1024', '768x1024', '1280x768', '720x1280'];
const FRAME_OPTIONS = [81, 121, 161, 241, 441];
const FPS_OPTIONS = [24, 30];

function ModelsTab({ settings, update, t }: {
  settings: ReturnType<typeof useSettings.getState>['settings'];
  update: ReturnType<typeof useSettings.getState>['update'];
  t: ReturnType<typeof useTranslation>;
}) {
  const updateServer = useSettings((s) => s.updateServer);
  const [models, setModels] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [fetchMsg, setFetchMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savedHint, setSavedHint] = useState(false);

  async function fetchModels() {
    setFetching(true);
    setFetchMsg(null);
    try {
      const params = new URLSearchParams();
      if (settings.baseUrl) params.set('baseUrl', settings.baseUrl);
      const resp = await fetch(`/api/agnes/models?${params}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data.models && Array.isArray(data.models)) {
        setModels(data.models);
        setFetchMsg({ ok: true, text: t('settings.models.fetchOk', { count: data.models.length }) });
      } else {
        throw new Error(data.error || 'Invalid response');
      }
    } catch (e: unknown) {
      setFetchMsg({ ok: false, text: `${t('settings.models.fetchFail')}: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setFetching(false);
    }
  }

  function updateModel(field: 'textModel' | 'imageModel' | 'videoModel', value: string) {
    update({ [field]: value } as Partial<typeof settings>);
    updateServer({ [field]: value }).then(() => {
      setSavedHint(true);
      setTimeout(() => setSavedHint(false), 1500);
    });
  }

  const defaults = { textModel: 'agnes-2.0-flash', imageModel: 'agnes-image-2.1-flash', videoModel: 'agnes-video-v2.0' };

  function resetDefaults() {
    update(defaults);
    updateServer(defaults);
  }

  return (
    <div>
      <div className="mb-5 flex items-center gap-3">
        <button
          onClick={fetchModels}
          disabled={fetching}
          className="rounded border px-4 py-2 font-mono text-[11px] tracking-wider transition-colors disabled:opacity-50"
          style={{ borderColor: 'var(--c-phosphor)', color: 'var(--c-phosphor)' }}
        >
          {fetching ? t('settings.models.fetching') : `↻ ${t('settings.models.fetchLatest')}`}
        </button>
        {fetchMsg && (
          <span
            className="font-mono text-[11px]"
            style={{ color: fetchMsg.ok ? 'var(--c-phosphor)' : 'var(--c-rust)' }}
          >
            {fetchMsg.ok ? '✓' : '✕'} {fetchMsg.text}
          </span>
        )}
      </div>

      {models.length > 0 && (
        <div className="mb-5 rounded border p-3" style={{ borderColor: 'var(--c-edge)', background: 'var(--c-void)' }}>
          <p className="mb-2 font-mono text-[9px] tracking-[0.15em]" style={{ color: 'var(--c-text-faint)' }}>
            {t('settings.docs.models')} ({models.length})
          </p>
          <div className="flex flex-wrap gap-1.5">
            {models.map((m) => (
              <span
                key={m}
                className="rounded border px-2 py-0.5 font-mono text-[10px]"
                style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-dim)' }}
              >
                {m}
              </span>
            ))}
          </div>
        </div>
      )}

      {savedHint && (
        <span className="mb-3 block font-mono text-[10px]" style={{ color: 'var(--c-phosphor)' }}>✓ {t('common.saved')}</span>
      )}

      <datalist id="agnes-models-list">
        {models.map((m) => <option key={m} value={m} />)}
      </datalist>

      <Field label={t('settings.models.textModel')}>
        <input
          list="agnes-models-list"
          value={settings.textModel}
          onChange={(e) => updateModel('textModel', e.target.value)}
          placeholder={defaults.textModel}
          className={inputClass}
          style={inputStyle}
        />
      </Field>

      <Field label={t('settings.models.imageModel')}>
        <input
          list="agnes-models-list"
          value={settings.imageModel}
          onChange={(e) => updateModel('imageModel', e.target.value)}
          placeholder={defaults.imageModel}
          className={inputClass}
          style={inputStyle}
        />
      </Field>

      <Field label={t('settings.models.videoModel')}>
        <input
          list="agnes-models-list"
          value={settings.videoModel}
          onChange={(e) => updateModel('videoModel', e.target.value)}
          placeholder={defaults.videoModel}
          className={inputClass}
          style={inputStyle}
        />
      </Field>

      <button
        onClick={resetDefaults}
        className="rounded border px-3 py-1.5 font-mono text-[10px] tracking-wider transition-colors"
        style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-dim)' }}
      >
        ↺ {t('settings.models.reset')}
      </button>
    </div>
  );
}

function GenTab({ settings, update, t }: {
  settings: ReturnType<typeof useSettings.getState>['settings'];
  update: ReturnType<typeof useSettings.getState>['update'];
  t: ReturnType<typeof useTranslation>;
}) {
  const updateServer = useSettings((s) => s.updateServer);
  const [savedHint, setSavedHint] = useState(false);

  function updateGen(patch: Parameters<typeof update>[0]) {
    update(patch);
    updateServer(patch).then(() => {
      setSavedHint(true);
      setTimeout(() => setSavedHint(false), 1500);
    });
  }

  return (
    <div>
      {savedHint && (
        <span className="mb-3 block font-mono text-[10px]" style={{ color: 'var(--c-phosphor)' }}>✓ {t('common.saved')}</span>
      )}

      <Field label={t('settings.gen.defaultSize')}>
        <select
          value={settings.defaultImageSize}
          onChange={(e) => updateGen({ defaultImageSize: e.target.value })}
          className={inputClass}
          style={inputStyle}
        >
          {SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </Field>

      <div className="grid grid-cols-2 gap-4">
        <Field label={t('settings.gen.defaultFrames')}>
          <select
            value={settings.defaultVideoFrames}
            onChange={(e) => updateGen({ defaultVideoFrames: Number(e.target.value) })}
            className={inputClass}
            style={inputStyle}
          >
            {FRAME_OPTIONS.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </Field>

        <Field label={t('settings.gen.defaultFps')}>
          <select
            value={settings.defaultVideoFps}
            onChange={(e) => updateGen({ defaultVideoFps: Number(e.target.value) })}
            className={inputClass}
            style={inputStyle}
          >
            {FPS_OPTIONS.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </Field>
      </div>

      <Field label={t('settings.gen.autoTranslate')}>
        <label className="flex cursor-pointer items-center gap-2.5">
          <input
            type="checkbox"
            checked={settings.autoTranslate}
            onChange={(e) => updateGen({ autoTranslate: e.target.checked })}
            style={{ accentColor: 'var(--c-amber)', width: '16px', height: '16px' }}
          />
          <span className="text-[13px]" style={{ color: 'var(--c-text-dim)' }}>
            {settings.autoTranslate ? '✓' : '○'} ON
          </span>
        </label>
      </Field>
    </div>
  );
}

function AppearanceTab({ settings, update, t }: {
  settings: ReturnType<typeof useSettings.getState>['settings'];
  update: ReturnType<typeof useSettings.getState>['update'];
  t: ReturnType<typeof useTranslation>;
}) {
  const themes: { key: Theme; labelKey: string; icon: string }[] = [
    { key: 'dark', labelKey: 'settings.app.themeDark', icon: '◆' },
    { key: 'light', labelKey: 'settings.app.themeLight', icon: '◇' },
  ];

  return (
    <div>
      <Field label={t('settings.app.theme')}>
        <div className="flex gap-3">
          {themes.map((th) => (
            <button
              key={th.key}
              onClick={() => update({ theme: th.key })}
              className="flex flex-1 items-center justify-center gap-2 rounded border py-3 font-mono text-[12px] transition-colors"
              style={{
                borderColor: settings.theme === th.key ? 'var(--c-amber)' : 'var(--c-line)',
                color: settings.theme === th.key ? 'var(--c-amber)' : 'var(--c-text-dim)',
                background: settings.theme === th.key ? 'color-mix(in srgb, var(--c-amber) 10%, transparent)' : 'var(--c-void)',
              }}
            >
              <span>{th.icon}</span>
              {t(th.labelKey)}
            </button>
          ))}
        </div>
      </Field>

      <Field label={t('settings.app.animations')}>
        <label className="flex cursor-pointer items-center gap-2.5">
          <input
            type="checkbox"
            checked={settings.animations}
            onChange={(e) => update({ animations: e.target.checked })}
            style={{ accentColor: 'var(--c-amber)', width: '16px', height: '16px' }}
          />
          <span className="text-[13px]" style={{ color: 'var(--c-text-dim)' }}>
            {settings.animations ? '✓' : '○'} ON
          </span>
        </label>
      </Field>
    </div>
  );
}

function LanguageTab({ settings, update, t }: {
  settings: ReturnType<typeof useSettings.getState>['settings'];
  update: ReturnType<typeof useSettings.getState>['update'];
  t: ReturnType<typeof useTranslation>;
}) {
  const langs: { key: Language; labelKey: string }[] = [
    { key: 'zh', labelKey: 'settings.lang.zh' },
    { key: 'en', labelKey: 'settings.lang.en' },
  ];

  return (
    <div>
      <Field label={t('settings.tab.language')}>
        <div className="flex gap-3">
          {langs.map((lg) => (
            <button
              key={lg.key}
              onClick={() => update({ language: lg.key })}
              className="flex-1 rounded border py-3 font-[family-name:var(--font-display)] text-[14px] transition-colors"
              style={{
                borderColor: settings.language === lg.key ? 'var(--c-amber)' : 'var(--c-line)',
                color: settings.language === lg.key ? 'var(--c-amber)' : 'var(--c-text-dim)',
                background: settings.language === lg.key ? 'color-mix(in srgb, var(--c-amber) 10%, transparent)' : 'var(--c-void)',
              }}
            >
              {t(lg.labelKey)}
            </button>
          ))}
        </div>
      </Field>
    </div>
  );
}

// ---------- [F5] 存储管理 ----------

interface StorageStats {
  totalBytes: number;
  imagesBytes: number;
  videosBytes: number;
  uploadsBytes: number;
  entryCount: number;
  imageCount: number;
  videoCount: number;
  orphanFiles: number;
  manifestBytes: number;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function StorageTab({ t }: { t: ReturnType<typeof useTranslation> }) {
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    try {
      const resp = await fetch('/api/storage');
      if (resp.ok) setStats(await resp.json());
    } catch { /* 静默,界面显示未加载 */ }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function prune() {
    if (!window.confirm(t('settings.storage.pruneConfirm'))) return;
    setBusy(true);
    setMsg(null);
    try {
      const resp = await fetch('/api/storage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pruneUnfavorited' }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const r = await resp.json();
      setMsg({ ok: true, text: t('settings.storage.pruneDone', { count: r.count, size: fmtBytes(r.bytes) }) });
      await load();
    } catch (e: unknown) {
      setMsg({ ok: false, text: `${t('settings.storage.pruneFail')}: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  }

  const rows: { label: string; value: string }[] = stats ? [
    { label: t('settings.storage.total'), value: fmtBytes(stats.totalBytes) },
    { label: t('settings.storage.images'), value: `${fmtBytes(stats.imagesBytes)} · ${stats.imageCount}` },
    { label: t('settings.storage.videos'), value: `${fmtBytes(stats.videosBytes)} · ${stats.videoCount}` },
    { label: t('settings.storage.uploads'), value: fmtBytes(stats.uploadsBytes) },
    { label: t('settings.storage.entries'), value: String(stats.entryCount) },
    { label: t('settings.storage.orphans'), value: String(stats.orphanFiles) },
  ] : [];

  return (
    <div>
      {stats ? (
        <div className="mb-5 rounded border p-3" style={{ borderColor: 'var(--c-edge)', background: 'var(--c-void)' }}>
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between border-b py-1.5 last:border-b-0" style={{ borderColor: 'var(--c-edge)' }}>
              <span className="font-mono text-[10px] tracking-wider" style={{ color: 'var(--c-text-faint)' }}>{r.label}</span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--c-text-dim)' }}>{r.value}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mb-5 font-mono text-[10px] flicker" style={{ color: 'var(--c-text-faint)' }}>LOADING…</p>
      )}

      <button
        onClick={prune}
        disabled={busy}
        className="rounded border px-4 py-2 font-mono text-[11px] tracking-wider transition-colors disabled:opacity-50"
        style={{ borderColor: 'var(--c-rust)', color: 'var(--c-rust)' }}
      >
        {busy ? '…' : `✕ ${t('settings.storage.prune')}`}
      </button>
      {msg && (
        <p className="mt-3 font-mono text-[10px] leading-relaxed" style={{ color: msg.ok ? 'var(--c-phosphor)' : 'var(--c-rust)' }}>
          {msg.ok ? '✓' : '✕'} {msg.text}
        </p>
      )}
      <p className="mt-4 font-mono text-[9px] leading-relaxed" style={{ color: 'var(--c-text-ghost)' }}>
        {t('settings.storage.hint')}
      </p>
    </div>
  );
}
