'use client';

// 首页 Dashboard —— 项目卡片列表 + 新建/导入/设置
import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { getAllProjects, saveProject, type Project } from '@/lib/db';
import { useFlowStore } from '@/lib/store';
import { useSettings } from '@/lib/settings';
import { useTranslation } from '@/lib/i18n';
import { useToast } from '@/lib/useToast';
import { importWorkflow, decodeShareHash } from '@/lib/workflow-io';
import { TEMPLATES, type WorkflowTemplate } from '@/lib/templates';
import { ProjectCard } from './ProjectCard';
import { SettingsModal } from './SettingsModal';

export function Dashboard() {
  const t = useTranslation();
  const router = useRouter();
  const pushToast = useToast((s) => s.push);
  const createProject = useFlowStore((s) => s.createProject);
  const loadSettings = useSettings((s) => s.load);

  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 首次加载:读设置 + 项目列表
  useEffect(() => {
    (async () => {
      await loadSettings();
      await refresh();
      setLoading(false);
      // [F7] 分享链接导入:URL hash 带 #wf=<base64> 时弹确认导入
      await maybeImportShared();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 分享链接落地:解码 + 确认 + 建项目 + 跳画布;无论成败都清掉 hash(避免刷新重复弹)
  async function maybeImportShared() {
    const result = decodeShareHash();
    history.replaceState(null, '', location.pathname + location.search);
    if (!result) return;
    if (!result.ok || !result.project) {
      pushToast(result.error || t('toast.importFailed'), 'error');
      return;
    }
    if (!window.confirm(t('dashboard.shareImportConfirm', { name: result.project.name }))) return;
    try {
      const { genId } = await import('@/lib/store');
      const id = genId('proj');
      const now = new Date().toISOString();
      const project: Project = {
        id,
        name: result.project.name,
        nodes: result.project.nodes,
        edges: result.project.edges,
        createdAt: now,
        updatedAt: now,
      };
      await saveProject(project);
      for (const w of result.warnings || []) pushToast(w, 'info');
      pushToast(t('toast.workflowImported', { name: project.name }), 'success');
      router.push(`/canvas/${id}`);
    } catch (e) {
      console.error('分享链接导入失败:', e);
      pushToast(t('toast.importFailed'), 'error');
    }
  }

  async function refresh() {
    const all = await getAllProjects();
    setProjects(all);
  }

  async function handleNewProject() {
    try {
      const name = t('dashboard.untitled');
      const id = await createProject(name);
      pushToast(t('toast.projectCreated'), 'success');
      router.push(`/canvas/${id}`);
    } catch (e) {
      // [BugFix] IndexedDB 写失败此前是 unhandled rejection,新建静默失败
      console.error('新建项目失败:', e);
      pushToast(t('toast.saveFailed'), 'error');
    }
  }

  async function handleImportClick() {
    fileInputRef.current?.click();
  }

  // 从模板创建项目
  async function createFromTemplate(template: WorkflowTemplate) {
    const { genId } = await import('@/lib/store');
    const id = genId('proj');
    const now = new Date().toISOString();
    // 深拷贝模板的 nodes/edges,重新生成 id 避免冲突
    const idMap = new Map<string, string>();
    const nodes = template.nodes.map((n) => {
      const newId = genId(n.type || 'node');
      idMap.set(n.id, newId);
      return { ...n, id: newId, data: { ...n.data } };
    });
    const edges = template.edges.map((e) => ({
      ...e,
      id: genId('edge'),
      source: idMap.get(e.source) || e.source,
      target: idMap.get(e.target) || e.target,
    }));
    const project: Project = {
      id,
      name: t(template.nameKey),
      nodes,
      edges,
      createdAt: now,
      updatedAt: now,
    };
    await saveProject(project);
    pushToast(t('toast.projectCreated'), 'success');
    router.push(`/canvas/${id}`);
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // [BugFix] 无论成败都先清空 input:失败 return 跳过清空的话,
    // 重选同一个文件不触发 onChange
    e.target.value = '';
    if (!file) return;
    try {
      const result = await importWorkflow(file);
      if (!result.ok || !result.project) {
        pushToast(result.error || t('toast.importFailed'), 'error');
        return;
      }
      // 创建新项目
      const { genId } = await import('@/lib/store');
      const id = genId('proj');
      const now = new Date().toISOString();
      const project: Project = {
        id,
        name: result.project.name,
        nodes: result.project.nodes,
        edges: result.project.edges,
        createdAt: now,
        updatedAt: now,
      };
      await saveProject(project);
      pushToast(t('toast.workflowImported', { name: project.name }), 'success');
      await refresh();
    } catch (err) {
      console.error('导入工作流失败:', err);
      pushToast(t('toast.importFailed'), 'error');
    }
  }

  if (loading) {
    return (
      <div className="flex h-[100dvh] items-center justify-center" style={{ background: 'var(--c-void)' }}>
        <span className="font-mono text-sm flicker" style={{ color: 'var(--c-amber)' }}>◈ LOADING…</span>
      </div>
    );
  }

  const isEmpty = projects.length === 0;

  return (
    <div className="relative flex min-h-[100dvh] flex-col overflow-hidden" style={{ background: 'var(--c-void)' }}>
      {/* 顶栏 */}
      <header
        className="relative z-10 border-b backdrop-blur-md"
        style={{ borderColor: 'var(--c-edge)', background: 'color-mix(in srgb, var(--c-void) 95%, transparent)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded border"
              style={{ borderColor: 'color-mix(in srgb, var(--c-amber) 40%, transparent)', background: 'color-mix(in srgb, var(--c-amber) 10%, transparent)' }}
            >
              <span className="font-mono text-base flicker" style={{ color: 'var(--c-amber)' }}>◈</span>
            </div>
            <div className="min-w-0">
              <h1 className="truncate font-[family-name:var(--font-display)] text-[15px] font-semibold leading-none tracking-wide sm:text-[16px]" style={{ color: 'var(--c-text)' }}>
                {t('dashboard.title')}
              </h1>
              <p className="mt-1 hidden font-mono text-[9px] tracking-[0.2em] sm:block" style={{ color: 'var(--c-text-faint)' }}>
                {t('dashboard.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input ref={fileInputRef} type="file" accept=".json" className="hidden" onChange={handleFileChange} />
            <button
              onClick={() => router.push('/gallery')}
              className="flex items-center justify-center rounded border px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider transition-colors touch-target-44"
              style={{
                borderColor: 'color-mix(in srgb, var(--c-amber) 40%, transparent)',
                color: 'var(--c-amber)',
              }}
              title={t('gallery.title')}
              aria-label={t('gallery.title')}
            >
              ★ <span className="ml-1 hidden sm:inline">{t('gallery.title')}</span>
            </button>
            <button
              onClick={handleImportClick}
              className="flex items-center justify-center rounded border px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider transition-colors touch-target-44"
              style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-dim)' }}
              title={t('dashboard.importWorkflow')}
              aria-label={t('dashboard.importWorkflow')}
            >
              ↑ <span className="ml-1 hidden sm:inline">{t('dashboard.importWorkflow')}</span>
            </button>
            <button
              onClick={handleNewProject}
              className="flex items-center justify-center rounded border px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider transition-colors touch-target-44"
              style={{
                borderColor: 'color-mix(in srgb, var(--c-amber) 50%, transparent)',
                background: 'color-mix(in srgb, var(--c-amber) 12%, transparent)',
                color: 'var(--c-amber)',
              }}
              title={t('dashboard.newProject')}
              aria-label={t('dashboard.newProject')}
            >
              + <span className="ml-1 hidden sm:inline">{t('dashboard.newProject')}</span>
            </button>
            <button
              onClick={() => setSettingsOpen(true)}
              className="flex items-center justify-center rounded border px-3 py-1.5 font-mono text-[12px] font-semibold transition-colors touch-target-44"
              style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-dim)' }}
              title={t('dashboard.settings')}
              aria-label={t('dashboard.settings')}
            >
              ⚙
            </button>
          </div>
        </div>
      </header>

      {/* 项目网格 */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-5">
        {isEmpty ? (
          // 空状态
          <div className="flex h-full min-h-[400px] flex-col items-center justify-center">
            <div className="relative mb-6 h-24 w-24">
              <div
                className="absolute inset-0 rounded-full border opacity-40"
                style={{ borderColor: 'var(--c-amber)', animation: 'flicker 3s ease-in-out infinite' }}
              />
              <div
                className="absolute inset-4 rounded-full border opacity-25"
                style={{ borderColor: 'var(--c-phosphor)' }}
              />
              <div
                className="absolute inset-0 flex items-center justify-center font-mono text-4xl"
                style={{ color: 'var(--c-amber)', textShadow: '0 0 16px var(--c-bg-glow-1)' }}
              >
                ◈
              </div>
            </div>
            <h2 className="font-[family-name:var(--font-display)] text-xl font-semibold" style={{ color: 'var(--c-text-dim)' }}>
              {t('dashboard.empty.title')}
            </h2>
            <p className="mt-2 text-[13px]" style={{ color: 'var(--c-text-faint)' }}>
              {t('dashboard.empty.desc')}
            </p>
            <button
              onClick={handleNewProject}
              className="mt-6 rounded border px-6 py-2.5 font-mono text-[11px] font-semibold tracking-wider transition-all"
              style={{
                borderColor: 'color-mix(in srgb, var(--c-amber) 50%, transparent)',
                background: 'color-mix(in srgb, var(--c-amber) 12%, transparent)',
                color: 'var(--c-amber)',
              }}
            >
              + {t('dashboard.empty.create')}
            </button>

            {/* 模板区 */}
            <div className="mt-10 w-full max-w-3xl">
              <p className="mb-4 font-mono text-[10px] tracking-[0.2em]" style={{ color: 'var(--c-text-faint)' }}>
                {t('template.section')}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    onClick={() => createFromTemplate(tpl)}
                    className="group flex flex-col gap-2 rounded-md border p-4 text-left transition-all hover:-translate-y-0.5"
                    style={{ borderColor: 'var(--c-edge)', background: 'var(--c-ink)' }}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className="flex h-8 w-8 items-center justify-center rounded border text-base"
                        style={{
                          borderColor: 'color-mix(in srgb, var(--c-amber) 30%, transparent)',
                          background: 'color-mix(in srgb, var(--c-amber) 8%, transparent)',
                          color: 'var(--c-amber)',
                        }}
                      >
                        {tpl.icon}
                      </span>
                      <span className="font-[family-name:var(--font-display)] text-[13px] font-semibold" style={{ color: 'var(--c-text)' }}>
                        {t(tpl.nameKey)}
                      </span>
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--c-text-faint)' }}>
                      {t(tpl.descKey)}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <h2 className="mb-4 font-mono text-[10px] tracking-[0.2em]" style={{ color: 'var(--c-text-faint)' }}>
              {t('dashboard.recentProjects')}
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {projects.map((p) => (
                <ProjectCard key={p.id} project={p} onDeleted={refresh} />
              ))}

              {/* 新建卡片 */}
              <button
                onClick={handleNewProject}
                className="flex min-h-[180px] flex-col items-center justify-center gap-2 rounded-md border border-dashed py-8 transition-all hover:-translate-y-0.5"
                style={{ borderColor: 'var(--c-line)' }}
              >
                <span className="font-mono text-2xl" style={{ color: 'var(--c-text-faint)' }}>＋</span>
                <span className="font-mono text-[10px] tracking-wider" style={{ color: 'var(--c-text-faint)' }}>
                  {t('dashboard.newProject')}
                </span>
              </button>
            </div>
          </>
        )}
      </main>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
