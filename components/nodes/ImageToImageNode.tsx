'use client';

import { useFlowStore } from '@/lib/store';
import { useTranslation } from '@/lib/i18n';
import { NodeShell, NodeLabel, ResultThumb, selectClass, selectStyle } from './NodeShell';
import { FavoriteButton } from './FavoriteButton';
import { ResultGallery } from './ResultGallery';
import { NodeMentionInput } from '@/components/NodeMentionInput';
import type { ImageToImageData } from '@/lib/types';

const SIZES = ['1024x768', '1024x1024', '768x1024'];
const COUNTS = [1, 2, 4];

export function ImageToImageNode({ id, data }: { id: string; data: ImageToImageData }) {
  const update = useFlowStore((s) => s.updateNodeData);
  const run = useFlowStore((s) => s.runNode);
  const t = useTranslation();

  return (
    <NodeShell
      id={id}
      title={t('node.imageToImage')}
      sigil="ℜ"
      accent="phosphor"
      status={data.status}
      error={data.error}
      hasTarget
      onRun={() => run(id)}
      runLabel="TRANSFORM"
    >
      <div
        className="rounded border border-dashed px-2 py-1.5 text-center font-mono text-[10px]"
        style={{ borderColor: 'var(--c-line)', color: 'var(--c-text-ghost)' }}
      >
        ← {t('node.upstreamHint.imageMulti')}
      </div>
      <NodeLabel>{t('node.prompt')}</NodeLabel>
      <NodeMentionInput
        nodeId={id}
        value={data.prompt || ''}
        onChange={(v) => update(id, { prompt: v })}
        placeholder={t('node.promptPlaceholder.text')}
        rows={3}
      />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <NodeLabel>{t('node.size')}</NodeLabel>
          <select
            value={data.size || '1024x768'}
            onChange={(e) => update(id, { size: e.target.value })}
            className={selectClass}
            style={selectStyle}
          >
            {SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <NodeLabel>{t('node.count')}</NodeLabel>
          <select
            value={data.count ?? 1}
            onChange={(e) => update(id, { count: Number(e.target.value) })}
            className={selectClass}
            style={selectStyle}
          >
            {COUNTS.map((c) => (
              <option key={c} value={c}>
                ×{c}
              </option>
            ))}
          </select>
        </div>
      </div>
      {/* [F1] 本批结果网格:点选切换主图 */}
      <ResultGallery
        gallery={data.gallery || []}
        activeUrl={data.cachedUrl}
        onPick={(g) => update(id, { resultUrl: g.url, cachedUrl: g.cached || g.url })}
      />
      {data.cachedUrl && (
        <>
          <ResultThumb url={data.cachedUrl} />
          <div className="flex items-center gap-2">
            <a
              href={data.cachedUrl}
              download={`agnes-image-${id}.png`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex flex-1 items-center justify-center gap-1.5 rounded border px-3 py-1.5 font-mono text-[10px] tracking-[0.15em] transition-all"
              style={{
                borderColor: 'color-mix(in srgb, var(--c-phosphor) 40%, transparent)',
                background: 'var(--c-void)',
                color: 'var(--c-phosphor)',
              }}
            >
              ↓ {t('node.download')}
            </a>
            <FavoriteButton cachedUrl={data.cachedUrl} />
          </div>
        </>
      )}
    </NodeShell>
  );
}
