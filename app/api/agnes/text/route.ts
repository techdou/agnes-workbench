// 文本生成代理
import { NextRequest, NextResponse } from 'next/server';
import { generateText, type CallContext } from '@/lib/agnes';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';

export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return sameOriginReject();
    const body = await req.json();
    const { prompt, system, temperature, maxTokens, textModel, baseUrl, autoTranslate } = body;
    if (!prompt) return NextResponse.json({ error: 'prompt 必填' }, { status: 400 });
    const ctx: CallContext = {
      apiKey: req.headers.get('X-Agnes-Key'),
      textModel,
      baseUrl,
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
