// 图像生成代理(文生图 + 图生图,图生图支持多图参考)
import { NextRequest, NextResponse } from 'next/server';
import { textToImage, imageToImage, type CallContext } from '@/lib/agnes';
import { resolveLocalImages } from '@/lib/cache';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';

export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return sameOriginReject();
    const apiKey = req.headers.get('X-Agnes-Key');
    const body = await req.json();
    const { mode, prompt, size, inputImageUrls, imageModel, baseUrl, autoTranslate } = body;
    if (!prompt) return NextResponse.json({ error: 'prompt 必填' }, { status: 400 });
    // mode 白名单(与 video/create 对齐):拼错直接 400,不静默走文生图丢参考图
    if (mode !== undefined && mode !== 'text-to-image' && mode !== 'image-to-image') {
      return NextResponse.json({ error: `未知 mode: ${mode}` }, { status: 400 });
    }

    const ctx: CallContext = { apiKey, imageModel, baseUrl, autoTranslate };

    let result;
    if (mode === 'image-to-image') {
      let urls: string[] = Array.isArray(inputImageUrls)
        ? inputImageUrls
        : inputImageUrls ? [inputImageUrls] : [];
      if (urls.length === 0) {
        return NextResponse.json({ error: '图生图至少需要一张参考图(inputImageUrls)' }, { status: 400 });
      }
      urls = await resolveLocalImages(urls);
      result = await imageToImage(prompt, urls, size || '1024x768', ctx);
    } else {
      result = await textToImage(prompt, size || '1024x768', ctx);
    }
    // raw(完整上游响应)不回传:上游忽略 response_format 返回 b64 时体积翻倍,客户端只用 urls
    return NextResponse.json({ urls: result.urls });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    // 透传 Agnes 的 HTTP 状态码(503 队列满不该包成 500)
    const statusCode = (e as { statusCode?: number }).statusCode || 500;
    return NextResponse.json({ error: msg }, { status: statusCode });
  }
}
