'use client';

// 视频节点通用参数区(双主题 + 宽高/seed/负面词可调)
// [F4] seed + negativePrompt:上游 API 原生支持(agnes.VideoOptions),
// 此前无 UI 入口。调参迭代时"其他不变只改一个词"靠固定 seed 复现。
import { useState } from 'react';
import { NodeLabel, selectClass, selectStyle } from './NodeShell';
import { useTranslation } from '@/lib/i18n';

interface VideoParamsProps {
  numFrames: number;
  frameRate: number;
  width?: number;
  height?: number;
  seed?: number;
  negativePrompt?: string;
  onChange: (patch: {
    numFrames?: number;
    frameRate?: number;
    width?: number;
    height?: number;
    seed?: number;
    negativePrompt?: string;
  }) => void;
}

const FRAME_OPTIONS = [81, 121, 161, 241, 441];
const FPS_OPTIONS = [24, 30];

// 常用分辨率预设(宽高都是 8 的倍数);nameKey 走 i18n
const RES_PRESETS: { nameKey: string; w: number; h: number }[] = [
  { nameKey: 'vp.default', w: 1152, h: 768 },
  { nameKey: 'vp.portrait', w: 720, h: 1280 },
  { nameKey: 'vp.landscape', w: 1280, h: 720 },
  { nameKey: 'vp.square', w: 1024, h: 1024 },
];

export function VideoParams({ numFrames, frameRate, width, height, seed, negativePrompt, onChange }: VideoParamsProps) {
  const t = useTranslation();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const curPreset = RES_PRESETS.find((p) => p.w === width && p.h === height);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <NodeLabel>{t('vp.frames')}</NodeLabel>
          <select
            value={numFrames}
            onChange={(e) => onChange({ numFrames: Number(e.target.value) })}
            className={selectClass}
            style={selectStyle}
          >
            {FRAME_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f}f · {(f / frameRate).toFixed(1)}s
              </option>
            ))}
          </select>
        </div>
        <div>
          <NodeLabel>{t('vp.fps')}</NodeLabel>
          <select
            value={frameRate}
            onChange={(e) => onChange({ frameRate: Number(e.target.value) })}
            className={selectClass}
            style={selectStyle}
          >
            {FPS_OPTIONS.map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* [M12+F4] 高级参数(分辨率/seed/负面词):折叠式,默认收起省空间 */}
      <button
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="font-mono text-[9px] tracking-wider transition-colors"
        style={{ color: 'var(--c-text-faint)' }}
      >
        {showAdvanced ? '▾' : '▸'} {t('vp.advanced')}{' '}
        {curPreset ? `(${t(curPreset.nameKey)} ${curPreset.w}×${curPreset.h})` : width ? `(${width}×${height})` : ''}
        {seed != null ? ` · seed ${seed}` : ''}
      </button>
      {showAdvanced && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <NodeLabel>{t('vp.width')}</NodeLabel>
              <input
                type="number"
                step={8}
                value={width ?? ''}
                placeholder="1152"
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({ width: v ? Number(v) : undefined });
                }}
                className={selectClass}
                style={selectStyle}
              />
            </div>
            <div>
              <NodeLabel>{t('vp.height')}</NodeLabel>
              <input
                type="number"
                step={8}
                value={height ?? ''}
                placeholder="768"
                onChange={(e) => {
                  const v = e.target.value;
                  onChange({ height: v ? Number(v) : undefined });
                }}
                className={selectClass}
                style={selectStyle}
              />
            </div>
            <div className="col-span-2 flex flex-wrap gap-1">
              {RES_PRESETS.map((p) => (
                <button
                  key={p.nameKey}
                  onClick={() => onChange({ width: p.w, height: p.h })}
                  className="rounded border px-1.5 py-0.5 font-mono text-[9px] transition-colors"
                  style={{
                    borderColor: curPreset?.nameKey === p.nameKey ? 'var(--c-amber)' : 'var(--c-line)',
                    color: curPreset?.nameKey === p.nameKey ? 'var(--c-amber)' : 'var(--c-text-faint)',
                    background: 'var(--c-void)',
                  }}
                >
                  {t(p.nameKey)} {p.w}×{p.h}
                </button>
              ))}
            </div>
          </div>
          <div>
            <NodeLabel>{t('vp.seed')}</NodeLabel>
            <input
              type="number"
              value={seed ?? ''}
              placeholder={t('vp.seedPh')}
              onChange={(e) => {
                const v = e.target.value;
                onChange({ seed: v === '' ? undefined : Number(v) });
              }}
              className={selectClass}
              style={selectStyle}
            />
          </div>
          <div>
            <NodeLabel>{t('vp.negative')}</NodeLabel>
            <textarea
              value={negativePrompt ?? ''}
              placeholder={t('vp.negativePh')}
              rows={2}
              onChange={(e) => {
                onChange({ negativePrompt: e.target.value || undefined });
              }}
              className="w-full resize-none rounded border px-2.5 py-1.5 text-[12px] leading-relaxed transition-colors focus:outline-none"
              style={selectStyle}
            />
          </div>
        </>
      )}
    </div>
  );
}

// 进度条
export function VideoProgress({ progress, status }: { progress?: number; status: string }) {
  if (status !== 'running' && status !== 'done') return null;
  const pct = Math.max(0, Math.min(100, progress ?? 0));
  const barColor = status === 'done' ? 'var(--c-phosphor)' : 'var(--c-amber)';
  return (
    <div className="mt-1">
      <div className="h-1 w-full overflow-hidden rounded-full" style={{ background: 'var(--c-void)' }}>
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${pct}%`, background: barColor, boxShadow: `0 0 8px ${barColor}` }}
        />
      </div>
      <div className="mt-1 flex justify-between font-mono text-[9px] tracking-wider" style={{ color: 'var(--c-text-faint)' }}>
        <span>{status === 'done' ? 'COMPLETE' : 'INFERRING'}</span>
        <span>{pct}%</span>
      </div>
    </div>
  );
}
