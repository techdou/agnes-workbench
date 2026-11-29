import { describe, it, expect } from 'vitest';
import { migrateLegacyDefaults, DEFAULT_SETTINGS } from '../settings';

// [BugFix 2026-11-29] 存量设置迁移的回归测试
// 背景:10-22 视频迁移漏改 DEFAULT_SETTINGS.videoModel(留 v2.0),且只改默认值救不了
// 已保存过设置的存量用户(IndexedDB 旧值经 merge 覆盖新默认值)。migrateLegacyDefaults
// 在 load 时把官方上游的存量 v2.0 一次性迁到当前默认,自定义网关用户不越权代改。
describe('migrateLegacyDefaults 存量设置迁移', () => {
  const OFFICIAL = DEFAULT_SETTINGS.videoModel; // agnes-video-2.5-flash

  const base = {
    apiKey: '',
    textModel: 'agnes-3.0-flash',
    imageModel: 'agnes-image-2.5-flash',
    defaultImageSize: '1024x768',
    defaultVideoSeconds: '5',
    defaultVideoAspectRatio: '16:9',
    autoTranslate: true,
    theme: 'dark' as const,
    animations: true,
    language: 'zh' as const,
  };

  it('存量官方用户(videoModel=v2.0, baseUrl 空)→ 迁移到当前默认', () => {
    const s = migrateLegacyDefaults({ ...base, baseUrl: '', videoModel: 'agnes-video-v2.0' });
    expect(s.videoModel).toBe(OFFICIAL);
  });

  it('baseUrl 带官方域名(带 /v1、尾斜杠)也迁移', () => {
    for (const b of ['https://apihub.agnes-ai.com', 'https://apihub.agnes-ai.com/', 'https://apihub.agnes-ai.com/v1', ' https://apihub.agnes-ai.com/v1 ']) {
      const s = migrateLegacyDefaults({ ...base, baseUrl: b, videoModel: 'agnes-video-v2.0' });
      expect(s.videoModel).toBe(OFFICIAL);
    }
  });

  it('自定义网关用户(baseUrl 非官方)→ 不迁移,尊重显式选择', () => {
    const s = migrateLegacyDefaults({ ...base, baseUrl: 'https://my-gateway.example.com/v1', videoModel: 'agnes-video-v2.0' });
    expect(s.videoModel).toBe('agnes-video-v2.0');
  });

  it('官方上游但模型已是当前值 → 原样返回,不动', () => {
    const s = migrateLegacyDefaults({ ...base, baseUrl: '', videoModel: OFFICIAL });
    expect(s.videoModel).toBe(OFFICIAL);
    expect(s).toEqual({ ...base, baseUrl: '', videoModel: OFFICIAL });
  });

  it('迁移只动 videoModel,其余字段原样保留', () => {
    const s = migrateLegacyDefaults({ ...base, apiKey: 'user-key', baseUrl: '', videoModel: 'agnes-video-v2.0' });
    expect(s.videoModel).toBe(OFFICIAL);
    expect(s.apiKey).toBe('user-key');
    expect(s.textModel).toBe('agnes-3.0-flash');
    expect(s.language).toBe('zh');
  });
});
