// 文本生成代理(需登录 + 用户已配置 API Key,baseUrl SSRF 校验)
import { NextRequest, NextResponse } from 'next/server';
import { generateText, type CallContext } from '@/lib/agnes';
import { assertSafeExternalUrl } from '@/lib/cache';
import { getUserContext } from '@/lib/user-key';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';

export async function POST(req: NextRequest) {
  try {
    // 同源校验(CSRF 防护)在前,登录鉴权在后
    if (!isSameOrigin(req)) return sameOriginReject();
    const ctx0 = await getUserContext();
    if (!ctx0) {
      return NextResponse.json({ error: '未登录或账号已禁用' }, { status: 401 });
    }
    if (!ctx0.apiKey) {
      return NextResponse.json({ error: '请先在设置中配置 API Key' }, { status: 403 });
    }

    const body = await req.json();
    const { prompt, system, temperature, maxTokens, textModel, baseUrl, autoTranslate } = body;
    if (!prompt) return NextResponse.json({ error: 'prompt 必填' }, { status: 400 });

    if (baseUrl) await assertSafeExternalUrl(baseUrl);
    const safeBaseUrl = baseUrl;
    const ctx: CallContext = {
      apiKey: ctx0.apiKey,
      textModel,
      baseUrl: safeBaseUrl,
      autoTranslate,
    };
    const result = await generateText(prompt, { system, temperature, maxTokens }, ctx);
    return NextResponse.json({ content: result.content });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const statusCode = (e as { statusCode?: number }).statusCode || 500;
    return NextResponse.json({ error: msg }, { status: statusCode });
  }
}
