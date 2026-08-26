'use client';

// Command Palette —— 搜索式节点添加,替代横向滚动节点栏
// 触发:/ 键 或 Toolbar 的 + 按钮
// 交互:输入过滤 → 方向键导航 → Enter 添加 → Esc 关闭
// [F6] 底部"我的模板"分组:框选存下的子图模板一键插入(id 重映射 + 视口居中)
import { useState, useEffect, useRef, useMemo } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useFlowStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { NODE_METADATA, NODE_GROUP_ORDER, NODE_GROUP_LABEL_KEY, NODE_WIDTH, NODE_HEIGHT } from '@/lib/node-metadata';
import { listTemplates, deleteTemplate, type UserTemplate } from '@/lib/db';

interface CommandPaletteProps {
  onClose: () => void;
}

// 会话级添加计数器:连续添加节点时错开,不受画布已有节点数影响
let sessionAddCount = 0;

type PaletteItem =
  | { kind: 'node'; type: string; label: string; sigil: string; group: string }
  | { kind: 'template'; tpl: UserTemplate };

export function CommandPalette({ onClose }: CommandPaletteProps) {
  const t = useTranslation();
  const addNodeAt = useFlowStore((s) => s.addNodeAt);
  const insertTemplate = useFlowStore((s) => s.insertTemplate);
  const { screenToFlowPosition } = useReactFlow();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [templates, setTemplates] = useState<UserTemplate[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // [F6] 打开时拉一次用户模板
  useEffect(() => {
    listTemplates()
      .then(setTemplates)
      .catch(() => {});
  }, []);

  // 过滤:节点匹配类型名(中英文)/sigil;模板匹配名字
  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const nodeItems: PaletteItem[] = NODE_METADATA
      .filter((item) => {
        if (!q) return true;
        const nodeName = t(item.labelKey).toLowerCase();
        return nodeName.includes(q) || item.type.toLowerCase().includes(q) || item.sigil === query;
      })
      .map((item) => ({ kind: 'node' as const, type: item.type, label: t(item.labelKey), sigil: item.sigil, group: item.group }));
    const tplItems: PaletteItem[] = templates
      .filter((tpl) => !q || tpl.name.toLowerCase().includes(q))
      .map((tpl) => ({ kind: 'template' as const, tpl }));
    return [...nodeItems, ...tplItems];
  }, [query, templates, t]);

  const onQueryChange = (v: string) => {
    setQuery(v);
    setActiveIdx(0);
  };

  function viewportCenter() {
    const flowPos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    // 节点中心对齐视角中心 + 会话计数器错开连续添加
    const offset = sessionAddCount % 5;
    sessionAddCount++;
    return {
      x: flowPos.x - NODE_WIDTH / 2 + offset * 30,
      y: flowPos.y - NODE_HEIGHT / 2 + offset * 30,
    };
  }

  function add(type: string) {
    addNodeAt(type, viewportCenter());
    onClose();
  }

  // [F6] 插入子图模板(整体平移到视口中心)
  function addTemplate(tpl: UserTemplate) {
    const flowPos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    sessionAddCount++;
    insertTemplate(tpl.nodes, tpl.edges, flowPos);
    onClose();
  }

  // [F6] 删除模板(不入画布,关闭面板由外层 Esc/点击处理;这里只删数据并刷新列表)
  async function removeTemplate(id: string) {
    try {
      await deleteTemplate(id);
      setTemplates((prev) => prev.filter((tpl) => tpl.id !== id));
    } catch { /* 静默 */ }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') { onClose(); return; }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[activeIdx];
      if (!item) return;
      if (item.kind === 'node') add(item.type);
      else addTemplate(item.tpl);
    }
  }

  let runningIdx = -1;

  // 渲染一行(节点或模板共用样式)
  const renderRow = (item: PaletteItem, extra?: React.ReactNode) => {
    runningIdx++;
    const idx = runningIdx;
    const isActive = idx === activeIdx;
    const sigil = item.kind === 'node' ? item.sigil : '◈';
    const label = item.kind === 'node' ? item.label : item.tpl.name;
    return (
      <div
        key={item.kind === 'node' ? item.type : item.tpl.id}
        className="flex w-full items-center rounded transition-colors"
        style={{
          background: isActive ? 'color-mix(in srgb, var(--c-amber) 12%, transparent)' : 'transparent',
          borderLeft: `2px solid ${isActive ? 'var(--c-amber)' : 'transparent'}`,
        }}
        onMouseEnter={() => setActiveIdx(idx)}
      >
        <button
          onClick={() => (item.kind === 'node' ? add(item.type) : addTemplate(item.tpl))}
          className="flex flex-1 items-center gap-3 px-2 py-2.5 text-left sm:py-2"
        >
          <span
            className="w-5 text-center font-mono text-[13px]"
            style={{ color: isActive ? 'var(--c-amber)' : 'var(--c-text-dim)' }}
          >
            {sigil}
          </span>
          <span
            className="truncate font-[family-name:var(--font-display)] text-[13px]"
            style={{ color: isActive ? 'var(--c-text)' : 'var(--c-text-dim)' }}
          >
            {label}
          </span>
        </button>
        {extra}
      </div>
    );
  };

  const templateItems = items.filter((i) => i.kind === 'template');
  const nodeItems = items.filter((i) => i.kind === 'node');

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center p-3 pt-[10vh] sm:p-0 sm:pt-[15vh]"
      style={{ background: 'rgba(10,14,20,0.6)', backdropFilter: 'blur(8px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-lg border shadow-2xl"
        style={{ borderColor: 'var(--c-line)', background: 'var(--c-ink)', animation: 'fade-up 0.15s ease-out' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 搜索框 */}
        <div className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--c-edge)' }}>
          <span className="font-mono text-sm" style={{ color: 'var(--c-amber)' }}>＋</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('palette.placeholder')}
            className="flex-1 bg-transparent font-[family-name:var(--font-display)] text-[14px] focus:outline-none"
            style={{ color: 'var(--c-text)' }}
          />
          <kbd
            className="rounded border px-1.5 py-0.5 font-mono text-[9px]"
            style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-faint)' }}
          >
            ESC
          </kbd>
        </div>

        {/* 结果列表 */}
        <div className="max-h-[50vh] overflow-y-auto p-2">
          {items.length === 0 ? (
            <div className="py-8 text-center">
              <span className="font-mono text-[11px]" style={{ color: 'var(--c-text-ghost)' }}>
                {t('palette.empty')}
              </span>
            </div>
          ) : (
            <>
              {NODE_GROUP_ORDER.map((group) => {
                const groupItems = nodeItems.filter((i) => i.kind === 'node' && i.group === group);
                if (groupItems.length === 0) return null;
                return (
                  <div key={group} className="mb-1">
                    <div className="px-2 py-1 font-mono text-[8px] tracking-[0.2em]" style={{ color: 'var(--c-text-faint)' }}>
                      {t(NODE_GROUP_LABEL_KEY[group])}
                    </div>
                    {groupItems.map((item) => renderRow(item))}
                  </div>
                );
              })}
              {templateItems.length > 0 && (
                <div className="mb-1">
                  <div className="px-2 py-1 font-mono text-[8px] tracking-[0.2em]" style={{ color: 'var(--c-text-faint)' }}>
                    {t('palette.myTemplates')}
                  </div>
                  {templateItems.map((item) =>
                    renderRow(
                      item,
                      <button
                        onClick={() => item.kind === 'template' && removeTemplate(item.tpl.id)}
                        className="mr-1.5 shrink-0 rounded px-1.5 py-1 font-mono text-[10px] transition-colors"
                        style={{ color: 'var(--c-text-faint)' }}
                        title={t('palette.deleteTemplate')}
                        aria-label={t('palette.deleteTemplate')}
                      >
                        ✕
                      </button>
                    )
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* 底部提示 */}
        <div className="border-t px-4 py-2 font-mono text-[9px] tracking-wider" style={{ borderColor: 'var(--c-edge)', color: 'var(--c-text-ghost)' }}>
          {t('palette.hint')}
        </div>
      </div>
    </div>
  );
}
