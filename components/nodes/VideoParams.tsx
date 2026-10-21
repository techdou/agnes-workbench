'use client';

// 视频节点通用参数区(双主题)
// [2026-10-22] 迁移 2.5 schema:seconds(4-12)/aspect_ratio 替代帧数/帧率/宽高;
// 负面提示词控件移除(2.5 系列不支持 negative_prompt,发送会 400 forbidden field)。
// seed 保留(2.5 原生支持,固定 seed 复现结果)。
import { useState } from 'react';
import { NodeLabel, selectClass, selectStyle } from './NodeShell';
import { useTranslation } from '@/lib/i18n';

interface VideoParamsProps {
  seconds: string;
  aspectRatio: string;
  seed?: number;
  onChange: (patch: {
    seconds?: string;
    aspectRatio?: string;
    seed?: number;
  }) => void;
}

// 2.5 系列 API 约束:seconds "4"-"12" 字符串;aspect_ratio 六档(flash 固定 720P,16:9 实际输出 1280x704)
const SECOND_OPTIONS = ['4', '5', '6', '8', '10', '12'];
const AR_OPTIONS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];

export function VideoParams({ seconds, aspectRatio, seed, onChange }: VideoParamsProps) {
  const t = useTranslation();
  const [showAdvanced, setShowAdvanced] = useState(false);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <NodeLabel>{t('vp.seconds')}</NodeLabel>
          <select
            value={seconds}
            onChange={(e) => onChange({ seconds: e.target.value })}
            className={selectClass}
            style={selectStyle}
          >
            {SECOND_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}s
              </option>
            ))}
          </select>
        </div>
        <div>
          <NodeLabel>{t('vp.aspectRatio')}</NodeLabel>
          <select
            value={aspectRatio}
            onChange={(e) => onChange({ aspectRatio: e.target.value })}
            className={selectClass}
            style={selectStyle}
          >
            {AR_OPTIONS.map((ar) => (
              <option key={ar} value={ar}>
                {ar}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 高级参数(seed):折叠式,默认收起省空间 */}
      <button
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="font-mono text-[9px] tracking-wider transition-colors"
        style={{ color: 'var(--c-text-faint)' }}
      >
        {showAdvanced ? '▾' : '▸'} {t('vp.advanced')}
        {seed != null ? ` · seed ${seed}` : ''}
      </button>
      {showAdvanced && (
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
