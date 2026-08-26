'use client';

// NodeMentionInput —— 带 @提及的 textarea
// 输入 @ 时弹出已连线的上游节点列表,选中后插入 {@节点id} 标记
// 上游节点通过 store 的 edges 查询,只显示当前节点的 source
import { useState, useRef, useCallback, useMemo } from 'react';
import { useFlowStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { NODE_SIGIL } from '@/lib/node-metadata';
import { useDraftValue } from '@/lib/useDraftValue';
import { useShallow } from 'zustand/react/shallow';

interface NodeMentionInputProps {
  nodeId: string;          // 当前节点 id(用于查上游)
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  rows?: number;
  allowImageRef?: boolean; // 是否允许 @图片引用(默认 true;textToVideo 传 false)
}

export function NodeMentionInput({ nodeId, value, onChange, placeholder, rows = 3, allowImageRef = true }: NodeMentionInputProps) {
  const t = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false); // IME 组字期标记:只用于跳过 @ 检测(文本本身照常同步)
  // 本地草稿态受控:修 IME 拼音灌入 / 删除键光标跳走 / Ctrl+Z 失效(详见 useDraftValue)
  const [draft, change] = useDraftValue(value, onChange);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionStart, setMentionStart] = useState(-1);
  const [activeIdx, setActiveIdx] = useState(0);

  // 查上游节点(已连线到当前节点的 source 节点):text 节点始终纳入;图片节点受 allowImageRef 控制
  // [Perf] selector 收窄 + useShallow 浅比较:此前订阅全量 nodes/edges,视频轮询
  // 每 2-30s 一次 progress tick 会让全画布 mention 框全部重渲染;
  // 浅比较下未变化的节点对象引用相同 → 不触发本组件重渲染
  const upstreamNodes = useFlowStore(
    useShallow((s: { nodes: { id: string; type?: string; data?: Record<string, unknown> }[]; edges: { target: string; source: string }[] }) =>
      {
        const upstreamIds = new Set(s.edges.filter((e) => e.target === nodeId).map((e) => e.source));
        return s.nodes.filter((n) => {
          if (!upstreamIds.has(n.id)) return false;
          // 文本节点:有 text 字段即纳入(@ 引用文本内容),无论 allowImageRef
          if (n.type === 'text') {
            return !!(n.data as { text?: string } | undefined)?.text;
          }
          // 图片节点:仅在 allowImageRef 时纳入
          if (!allowImageRef) return false;
          const d = n.data as { resultUrl?: string; imageUrl?: string; cachedUrl?: string } | undefined;
          return !!(d?.resultUrl || d?.imageUrl || d?.cachedUrl);
        });
      }
    )
  );

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (!mentionOpen) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, upstreamNodes.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && upstreamNodes[activeIdx]) {
      e.preventDefault();
      insertMention(upstreamNodes[activeIdx].id);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMentionOpen(false);
    }
  }, [mentionOpen, upstreamNodes, activeIdx]);

  // 插入 {@节点id} 到光标位置
  function insertMention(sourceId: string) {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const cursor = textarea.selectionStart;
    const before = draft.slice(0, mentionStart);
    const after = draft.slice(cursor);
    const insertion = `{@${sourceId}}`;
    const newValue = before + insertion + after;
    change(newValue);
    setMentionOpen(false);
    // 光标移到插入内容后面
    requestAnimationFrame(() => {
      textarea.focus();
      const newPos = before.length + insertion.length;
      textarea.setSelectionRange(newPos, newPos);
    });
  }

  // @ 检测:光标前最近的 @,且 @ 后没有空格或换行
  function detectMention(text: string, cursor: number) {
    const beforeCursor = text.slice(0, cursor);
    const lastAt = beforeCursor.lastIndexOf('@');
    if (lastAt !== -1) {
      const textAfterAt = beforeCursor.slice(lastAt + 1);
      // @ 后只允许字母数字下划线(节点 id 格式),且不为空时过滤
      if (textAfterAt.length <= 20 && /^[\w]*$/.test(textAfterAt)) {
        setMentionStart(lastAt);
        setMentionOpen(true);
        setActiveIdx(0);
        return;
      }
    }
    setMentionOpen(false);
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const newValue = e.target.value;
    // 组字期也照常同步草稿+store:保持受控不变式(props==DOM),
    // 否则 React 的受控恢复机制会用旧 props 回灌 DOM,掐断组字会话(拼音字母被提交)
    change(newValue);
    // 组字期只跳过 @ 检测(拼音字母可能误命中 @ 过滤)
    if (composingRef.current) return;
    detectMention(newValue, e.target.selectionStart);
  }

  // IME 组字开始/结束:组字文本已在 input 事件中同步,结束后只需补检 @
  function handleCompositionEnd(e: React.CompositionEvent<HTMLTextAreaElement>) {
    composingRef.current = false;
    const ta = e.target as HTMLTextAreaElement;
    detectMention(ta.value, ta.selectionStart); // 组字结束后补检 @
  }

  // 过滤上游节点(基于 @ 后输入的文字,不读 ref 避免并发渲染问题)
  const filteredUpstream = useMemo(() => {
    if (!mentionOpen) return [];
    // handleChange 每次输入后,@ 后的文字就是 mentionStart+1 到 draft 末尾
    const textAfterAt = draft.slice(mentionStart + 1);
    if (!textAfterAt) return upstreamNodes;
    const q = textAfterAt.toLowerCase();
    return upstreamNodes.filter((n) => {
      const typeName = t(`node.${n.type}`).toLowerCase();
      return n.type?.toLowerCase().includes(q) ||
             typeName.includes(q) ||
             n.id.includes(textAfterAt);
    });
  }, [mentionOpen, mentionStart, draft, upstreamNodes, t]);

  return (
    <div className="relative">
      {upstreamNodes.length > 0 && (
        <p className="mb-1 font-mono text-[8px] tracking-wider" style={{ color: 'var(--c-text-ghost)' }}>
          {t('node.mentionHint')}
        </p>
      )}
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={handleChange}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={handleCompositionEnd}
        onKeyDown={handleKeyDown}
        onBlur={() => setTimeout(() => setMentionOpen(false), 150)}
        placeholder={placeholder}
        rows={rows}
        className="w-full resize-none rounded border px-2.5 py-1.5 font-[family-name:var(--font-display)] text-[13px] leading-relaxed transition-colors focus:outline-none"
        style={{ borderColor: 'var(--c-line)', background: 'var(--c-void)', color: 'var(--c-text)' }}
      />

      {/* @提及弹出列表 */}
      {mentionOpen && filteredUpstream.length > 0 && (
        <div
          className="absolute z-50 mt-1 max-h-48 w-full overflow-y-auto rounded border py-1 shadow-xl"
          style={{ borderColor: 'var(--c-line)', background: 'var(--c-panel)' }}
        >
          {filteredUpstream.map((n, idx) => {
            const isText = n.type === 'text';
            const d = n.data as { resultUrl?: string; imageUrl?: string; cachedUrl?: string; text?: string };
            const thumb = d.resultUrl || d.imageUrl || d.cachedUrl;
            const sigil = NODE_SIGIL[n.type || ''] || '◇';
            return (
              <button
                key={n.id}
                onMouseDown={(e) => { e.preventDefault(); insertMention(n.id); }}
                onMouseEnter={() => setActiveIdx(idx)}
                className="flex w-full items-center gap-2 px-2 py-1.5 text-left transition-colors"
                style={{
                  background: idx === activeIdx ? 'color-mix(in srgb, var(--c-phosphor) 12%, transparent)' : 'transparent',
                }}
              >
                {/* 文本节点:引号图标 + 文本预览;图片节点:缩略图 */}
                {isText ? (
                  <>
                    <span className="shrink-0 font-mono text-[14px] leading-none" style={{ color: 'var(--c-phosphor)' }}>❝</span>
                    <span
                      className="max-w-[80px] shrink-0 truncate font-[family-name:var(--font-display)] text-[10px]"
                      style={{ color: 'var(--c-text-dim)' }}
                      title={d.text}
                    >
                      {d.text}
                    </span>
                  </>
                ) : thumb ? (
                  <img src={thumb} alt="" className="h-6 w-6 shrink-0 rounded object-cover" />
                ) : null}
                <span className="font-mono text-[12px]" style={{ color: 'var(--c-amber)' }}>{sigil}</span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--c-text-dim)' }}>
                  {t(`node.${n.type}`)}
                </span>
                <span className="font-mono text-[9px]" style={{ color: 'var(--c-text-ghost)' }}>
                  #{n.id.slice(-4)}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
