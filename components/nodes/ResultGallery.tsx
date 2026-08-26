'use client';

// [F1] 批量生图结果网格 —— 展示本批全部结果缩略图,点选切换主图
// 只在 gallery.length > 1 时渲染;主图高亮(琥珀描边 + ★ 角标)
import { useTranslation } from '@/lib/i18n';
import type { ImageGalleryItem } from '@/lib/types';

interface ResultGalleryProps {
  gallery: ImageGalleryItem[];
  activeUrl?: string; // 当前主图的 cachedUrl(与 gallery item 的 cached 比较)
  onPick: (item: ImageGalleryItem) => void;
}

export function ResultGallery({ gallery, activeUrl, onPick }: ResultGalleryProps) {
  const t = useTranslation();
  if (!gallery || gallery.length <= 1) return null;
  return (
    <div>
      <p className="mb-1 font-mono text-[8px] tracking-wider" style={{ color: 'var(--c-text-ghost)' }}>
        {t('node.batchResults')}
      </p>
      <div className="grid grid-cols-4 gap-1">
        {gallery.map((g, i) => {
          const src = g.cached || g.url;
          const active = src === activeUrl;
          return (
            <button
              key={`${g.url}-${i}`}
              onClick={() => onPick(g)}
              className="relative aspect-square touch-target-44 overflow-hidden rounded border transition-all"
              style={{
                borderColor: active ? 'var(--c-amber)' : 'var(--c-line)',
                boxShadow: active ? '0 0 8px color-mix(in srgb, var(--c-amber) 40%, transparent)' : 'none',
              }}
              title={t('node.pickMain')}
              aria-label={`${t('node.pickMain')} ${i + 1}`}
              aria-pressed={active}
            >
              <img src={src} alt={`result ${i + 1}`} loading="lazy" className="h-full w-full object-cover" />
              {active && (
                <span
                  className="absolute bottom-0.5 right-0.5 rounded px-1 font-mono text-[7px] leading-none"
                  style={{ background: 'color-mix(in srgb, var(--c-void) 85%, transparent)', color: 'var(--c-amber)' }}
                >
                  ★
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
