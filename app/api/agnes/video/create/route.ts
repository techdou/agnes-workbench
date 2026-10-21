// 视频任务创建代理
import { NextRequest, NextResponse } from 'next/server';
import {
  createTextToVideo,
  createImageToVideo,
  createMultiImageVideo,
  type CallContext,
} from '@/lib/agnes';
import { resolveLocalImages } from '@/lib/cache';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';

export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return sameOriginReject();
    const apiKey = req.headers.get('X-Agnes-Key');
    const body = await req.json();
    const {
      mode, prompt, imageUrl, imageUrls,
      width, height, numFrames, frameRate, seed, negativePrompt,
      seconds, aspectRatio,
      videoModel, baseUrl, autoTranslate,
    } = body;

    if (!prompt) return NextResponse.json({ error: 'prompt 必填' }, { status: 400 });

    const ctx: CallContext = { apiKey, videoModel, baseUrl, autoTranslate };
    // seconds/aspectRatio:2.5 系列字段;其余 v2.0 字段保留(自定义网关兼容,按模型前缀在 lib/agnes.ts 分支)
    const opts = { width, height, numFrames, frameRate, seed, negativePrompt, seconds, aspectRatio };
    let result;

    if (mode === 'text') {
      result = await createTextToVideo(prompt, opts, ctx);
    } else if (mode === 'image') {
      if (!imageUrl) {
        return NextResponse.json({ error: '图生视频需要 imageUrl' }, { status: 400 });
      }
      // [Bug1] 同源 URL 转 data URL
      const [resolvedImg] = await resolveLocalImages([imageUrl]);
      result = await createImageToVideo(prompt, resolvedImg, opts, ctx);
    } else if (mode === 'multi' || mode === 'keyframe') {
      if (!Array.isArray(imageUrls) || imageUrls.length === 0) {
        return NextResponse.json({ error: '多图/关键帧需要 imageUrls 数组' }, { status: 400 });
      }
      // [Bug1] 同源 URL 转 data URL
      const resolvedImgs = await resolveLocalImages(imageUrls);
      const useKeyframes = mode === 'keyframe' || resolvedImgs.length >= 2;
      result = await createMultiImageVideo(
        prompt, resolvedImgs, useKeyframes ? 'keyframes' : 'ti2vid', opts, ctx
      );
    } else {
      return NextResponse.json({ error: `未知 mode: ${mode}` }, { status: 400 });
    }

    // raw 不回传:客户端只用 videoId/id/status,完整响应体积大且可能含 b64
    return NextResponse.json({
      videoId: result.videoId,
      taskId: result.taskId,
      id: result.id,
      status: result.status,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const statusCode = (e as { statusCode?: number }).statusCode || 500;
    return NextResponse.json({ error: msg }, { status: statusCode });
  }
}
