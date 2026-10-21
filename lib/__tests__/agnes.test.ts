import { describe, it, expect, vi, afterEach } from 'vitest';
import { extractVideoUrl, extractImageUrls, getVideoStatus, createTextToVideo, createImageToVideo, createMultiImageVideo } from '../agnes';

// extractVideoUrl 的回归测试
// 锁死 BugFix:Agnes 在 /v1/videos/{id} 路径完成态把 URL 藏在 metadata.url,
// 之前代码只查顶层 url/video_url,导致图生视频永远报"未返回 URL"
describe('extractVideoUrl', () => {
  it('从顶层 video_url 提取 URL(agnesapi 路径完成态)', () => {
    const data = {
      status: 'completed',
      video_url: 'https://platform-outputs.agnes-ai.space/videos/agnes-video-v2.0/abc.mp4',
    };
    expect(extractVideoUrl(data)).toBe(data.video_url);
  });

  it('从顶层 url 提取 URL(agnesapi 路径另一种返回)', () => {
    const data = {
      status: 'completed',
      url: 'https://platform-outputs.agnes-ai.space/videos/agnes-video-v2.0/abc.mp4',
    };
    expect(extractVideoUrl(data)).toBe(data.url);
  });

  it('从 metadata.url 提取 URL(/v1/videos/{id} 路径完成态——BugFix 核心场景)', () => {
    // 这是 2026-07-25 实测从 Agnes 真实抓到的响应结构
    const data = {
      id: 'task_4NJtF8piTI2QBmX98bwwJEaBcYRD6aHr',
      video_id: 'task_4NJtF8piTI2QBmX98bwwJEaBcYRD6aHr',
      task_id: 'task_4NJtF8piTI2QBmX98bwwJEaBcYRD6aHr',
      object: 'video',
      model: 'agnes-video-v2.0',
      status: 'completed',
      progress: 100,
      created_at: 1784979098,
      completed_at: 1784979207,
      seconds: '5.0',
      size: '1088x832',
      metadata: {
        size_mapping: {
          adjusted: true,
          height: 832,
          ratio: '4:3',
          resolution: '720p',
          width: 1088,
        },
        url: 'https://platform-outputs.agnes-ai.space/videos/agnes-video-v2.0/task_4NJtF8piTI2QBmX98bwwJEaBcYRD6aHr.mp4',
      },
      // 注意:顶层没有 url / video_url 字段
    };
    expect(extractVideoUrl(data)).toBe(data.metadata.url);
  });

  it('顶层 url 优先于 metadata.url(避免 metadata 误覆盖)', () => {
    const data = {
      url: 'https://top-level-url.example.com/video.mp4',
      metadata: {
        url: 'https://metadata-url.example.com/different.mp4',
      },
    };
    expect(extractVideoUrl(data)).toBe(data.url);
  });

  it('data 数组里的 url 也能提取(兼容 OpenAI 风格)', () => {
    const data = {
      data: [
        { url: 'https://platform-outputs.agnes-ai.space/videos/arr.mp4' },
      ],
    };
    expect(extractVideoUrl(data)).toBe(data.data[0].url);
  });

  it('对没有 url 的响应返回 undefined', () => {
    const data = {
      status: 'in_progress',
      progress: 30,
      metadata: { progress: 30 },
    };
    expect(extractVideoUrl(data)).toBeUndefined();
  });

  it('对 null/undefined 安全返回 undefined', () => {
    expect(extractVideoUrl(null as never)).toBeUndefined();
    expect(extractVideoUrl(undefined as never)).toBeUndefined();
  });

  it('非 http(s) 字符串不当成 URL(过滤脏字段)', () => {
    const data = {
      url: 'not-a-url',
      video_url: '/relative/path.mp4',
      metadata: { url: 'javascript:alert(1)' },
    };
    expect(extractVideoUrl(data)).toBeUndefined();
  });

  it('remixed_from_video_id 不被误认为 URL(防回归)', () => {
    // [H4] 注释里提到:remixed_from_video_id 语义是"源视频 ID",
    // 服务商哪天把它写成 URL 会把源视频当下载链接返回
    const data = {
      status: 'completed',
      remixed_from_video_id: 'task_abc123',
      metadata: {
        url: 'https://platform-outputs.agnes-ai.space/videos/correct.mp4',
      },
    };
    expect(extractVideoUrl(data)).toBe(data.metadata.url);
  });

  // ---------- [BugFix] metadata 搜索完整性 ----------
  // 图生视频完成态 URL 可能不在 metadata.url,而在 metadata 的其他输出字段。
  // 之前代码 metadata 段只硬查 metadata.url 单一路径(不像 data[] 段那样递归),
  // 导致图生视频 status=completed 却提取不到 URL,报"视频完成但未返回 URL"。

  it('从 metadata.video_url 提取 URL(图生视频可能的返回结构)', () => {
    const data = {
      status: 'completed',
      metadata: {
        video_url: 'https://platform-outputs.agnes-ai.space/videos/i2v-out.mp4',
      },
    };
    expect(extractVideoUrl(data)).toBe(data.metadata.video_url);
  });

  it('从 metadata.output_url 提取 URL(Agnes 字段名变体)', () => {
    const data = {
      status: 'completed',
      metadata: {
        output_url: 'https://platform-outputs.agnes-ai.space/videos/out.mp4',
      },
    };
    expect(extractVideoUrl(data)).toBe(data.metadata.output_url);
  });

  it('从顶层 output_url 提取 URL(常见视频 API 字段名)', () => {
    const data = {
      status: 'completed',
      output_url: 'https://platform-outputs.agnes-ai.space/videos/top.mp4',
    };
    expect(extractVideoUrl(data)).toBe(data.output_url);
  });

  it('顶层 url 优先于 metadata 其他输出字段(避免 metadata 覆盖)', () => {
    const data = {
      url: 'https://top.example.com/video.mp4',
      metadata: {
        output_url: 'https://meta.example.com/different.mp4',
      },
    };
    expect(extractVideoUrl(data)).toBe(data.url);
  });
});

// ---------- extractImageUrls ----------

describe('extractImageUrls', () => {
  it('data[] 里 b64_json 空串不产生无效 data URL(2026-08-27 Agnes 行为变化)', () => {
    // Agnes 现在在 data[] 里返回 b64_json:"" 空串占位(与 url 并存)
    const data = {
      data: [{ url: 'https://platform-outputs.agnes-ai.space/images/t2i/task_abc/out.png', b64_json: '' }],
    };
    expect(extractImageUrls(data)).toEqual([data.data[0].url]);
  });

  it('data[] 里非空 b64_json 仍转 data URL(b64 返回模式兼容)', () => {
    const data = { data: [{ b64_json: 'aGVsbG8=' }] };
    expect(extractImageUrls(data)).toEqual(['data:image/png;base64,aGVsbG8=']);
  });

  it('顶层 b64_json 空串同样过滤', () => {
    expect(extractImageUrls({ b64_json: '' })).toEqual([]);
  });
});

// ---------- getVideoStatus 端点路由 ----------
// [BugFix 2026-08-27] Agnes 服务端升级后 video_id 变为 'video_<base64>' 格式,
// legacy /v1/videos/{id} 只认 task_xxx,拿 video_id 查返回 400 task_not_exist
// (不是 404,旧的"仅 404 fallback"永不触发)。修法:按前缀选主端点 + 失败换路。

const jsonResp = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function mockFetchSequence(resps: { body: unknown; status?: number }[]) {
  let call = 0;
  const urls: string[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const r = resps[Math.min(call, resps.length - 1)];
    call++;
    return jsonResp(r.body, r.status ?? 200);
  });
  vi.stubGlobal('fetch', fn);
  return { urls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getVideoStatus 端点路由', () => {
  const VID = 'video_bGl0ZWxsbTpjdXN0b21fbGxtX3Byb3ZpZGVyOnZpZGVvXzEwMDE5MDRh';
  const TASK = 'task_0vLaivP1JvKO2z9SewHCxQwSMsAFA2dC';
  const DONE_BODY = {
    status: 'completed',
    progress: 100,
    url: 'https://platform-outputs.agnes-ai.space/videos/agnes-video-v2.0/abc.mp4',
  };

  it('video_ 前缀 id 直接走 /agnesapi(不走 legacy)——核心修复场景', async () => {
    const { urls } = mockFetchSequence([{ body: DONE_BODY }]);
    const r = await getVideoStatus(VID);
    expect(urls[0]).toContain('/agnesapi?');
    expect(urls[0]).toContain(`video_id=${encodeURIComponent(VID)}`);
    // [2026-10-22] 默认视频模型已迁移 agnes-video-2.5-flash,model_name 跟随默认值
    expect(urls[0]).toContain('model_name=agnes-video-2.5-flash');
    expect(urls).toHaveLength(1);
    expect(r.status).toBe('completed');
    expect(r.url).toBe(DONE_BODY.url);
  });

  it('task_ 前缀 id 走 legacy /v1/videos/{id}', async () => {
    const { urls } = mockFetchSequence([{ body: DONE_BODY }]);
    await getVideoStatus(TASK);
    expect(urls[0]).toContain(`/v1/videos/${TASK}`);
    expect(urls).toHaveLength(1);
  });

  it('主端点 400(task_not_exist)时换备用端点(前缀路由不绝对可靠的兜底)', async () => {
    const { urls } = mockFetchSequence([
      { body: { code: 'task_not_exist', message: 'task_not_exist' }, status: 400 },
      { body: DONE_BODY },
    ]);
    const r = await getVideoStatus(TASK); // legacy 400 → 换 /agnesapi
    expect(urls[0]).toContain(`/v1/videos/${TASK}`);
    expect(urls[1]).toContain('/agnesapi?');
    expect(r.status).toBe('completed');
  });

  it('主端点 404 时换备用端点', async () => {
    const { urls } = mockFetchSequence([
      { body: { error: 'not found' }, status: 404 },
      { body: DONE_BODY },
    ]);
    const r = await getVideoStatus(VID); // /agnesapi 404 → 换 legacy
    expect(urls[0]).toContain('/agnesapi?');
    expect(urls[1]).toContain('/v1/videos/');
    expect(r.status).toBe('completed');
  });

  it('401 鉴权失败直接抛,不换路(换路无意义)', async () => {
    const { urls } = mockFetchSequence([{ body: { error: 'unauthorized' }, status: 401 }]);
    await expect(getVideoStatus(VID)).rejects.toThrow();
    expect(urls).toHaveLength(1);
  });

  it('/agnesapi 的 status 值域(pending/inference)原样透传给上层判断', async () => {
    mockFetchSequence([{ body: { status: 'inference', progress: 42 } }]);
    const r = await getVideoStatus(VID);
    expect(r.status).toBe('inference');
    expect(r.progress).toBe(42);
  });
});

// [2026-10-22] 视频 2.5 系列新 schema 的 payload 构造测试
// 锁死模型族分支:agnes-video-2.5* → mode/seconds/size/aspect_ratio;其余 → v2.0 旧 schema
describe('createVideoTask 模型族分支(2.5 新 schema)', () => {
  const CREATED = { id: 'task_x', task_id: 'task_x', video_id: 'video_y', status: 'queued' };

  // 捕获 POST /v1/videos 的请求 body
  function mockCreateFetch() {
    const bodies: Record<string, unknown>[] = [];
    const fn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(init?.body ? JSON.parse(String(init.body)) : {});
      return jsonResp(CREATED);
    });
    vi.stubGlobal('fetch', fn);
    return { bodies };
  }

  // 纯 ASCII prompt 跳过自动翻译(单次 fetch = create 本身)
  const P = 'a red circle bouncing';

  it('文生视频(默认 2.5-flash)→ mode:text + seconds/size/aspect_ratio,无旧字段', async () => {
    const { bodies } = mockCreateFetch();
    await createTextToVideo(P);
    const p = bodies[0];
    expect(p.model).toBe('agnes-video-2.5-flash');
    expect(p.mode).toBe('text');
    expect(p.seconds).toBe('5');
    expect(p.size).toBe('720P');
    expect(p.aspect_ratio).toBe('16:9');
    expect(p).not.toHaveProperty('num_frames');
    expect(p).not.toHaveProperty('width');
    expect(p).not.toHaveProperty('frame_rate');
    expect(p).not.toHaveProperty('negative_prompt');
  });

  it('图生视频(单图)→ mode:keyframe + first_frame(保持首帧驱动语义)', async () => {
    const { bodies } = mockCreateFetch();
    await createImageToVideo(P, 'https://example.com/a.png', { seconds: '8', aspectRatio: '9:16', seed: 42 });
    const p = bodies[0];
    expect(p.mode).toBe('keyframe');
    expect(p.first_frame).toBe('https://example.com/a.png');
    expect(p.seconds).toBe('8');
    expect(p.aspect_ratio).toBe('9:16');
    expect(p.seed).toBe(42);
    expect(p).not.toHaveProperty('images');
    expect(p).not.toHaveProperty('last_frame');
  });

  it('多图 keyframes(2 图)→ first_frame + last_frame', async () => {
    const { bodies } = mockCreateFetch();
    await createMultiImageVideo(P, ['https://example.com/a.png', 'https://example.com/b.png'], 'keyframes');
    const p = bodies[0];
    expect(p.mode).toBe('keyframe');
    expect(p.first_frame).toBe('https://example.com/a.png');
    expect(p.last_frame).toBe('https://example.com/b.png');
  });

  it('多图 ti2vid(融合)→ mode:reference + images 数组', async () => {
    const { bodies } = mockCreateFetch();
    await createMultiImageVideo(P, ['https://example.com/a.png', 'https://example.com/b.png', 'https://example.com/c.png'], 'ti2vid');
    const p = bodies[0];
    expect(p.mode).toBe('reference');
    expect(p.images).toEqual(['https://example.com/a.png', 'https://example.com/b.png', 'https://example.com/c.png']);
    expect(p).not.toHaveProperty('extra_body');
  });

  it('自定义模型 agnes-video-v2.0 → 保留旧 schema(num_frames/width/frame_rate)', async () => {
    const { bodies } = mockCreateFetch();
    await createTextToVideo(P, { numFrames: 121, frameRate: 24, width: 1152, height: 768, negativePrompt: 'blurry' }, { videoModel: 'agnes-video-v2.0' });
    const p = bodies[0];
    expect(p.model).toBe('agnes-video-v2.0');
    expect(p.num_frames).toBe(121);
    expect(p.frame_rate).toBe(24);
    expect(p.width).toBe(1152);
    expect(p.height).toBe(768);
    expect(p.negative_prompt).toBe('blurry');
    expect(p).not.toHaveProperty('mode');
    expect(p).not.toHaveProperty('seconds');
  });

  it('2.5 系列 seconds 越界(13)在前端校验即抛,不发请求', async () => {
    const fn = vi.fn();
    vi.stubGlobal('fetch', fn);
    await expect(createTextToVideo(P, { seconds: '13' })).rejects.toThrow('seconds');
    expect(fn).not.toHaveBeenCalled();
  });
});
