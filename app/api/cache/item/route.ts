// 缓存条目:接收 JSON body {url, type, prompt, projectId},下载到本地,返回同源 URL
// 需登录,媒体归属当前用户
import { NextRequest, NextResponse } from 'next/server';
import { cacheExternalUrl } from '@/lib/cache';
import { requireUser, isAuthError } from '@/lib/auth-guard';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';

export async function POST(req: NextRequest) {
  try {
    // 同源校验(CSRF 防护)在前,鉴权在后
    if (!isSameOrigin(req)) return sameOriginReject();
    const session = await requireUser();
    if (isAuthError(session)) return session;

    const body = await req.json();
    const { url, type, prompt, projectId } = body as {
      url: string;
      type: 'image' | 'video';
      prompt?: string;
      projectId?: string;
    };
    if (!url) return NextResponse.json({ error: 'url 必填' }, { status: 400 });
    const result = await cacheExternalUrl(
      url,
      type || 'image',
      prompt,
      projectId,
      session.user.id
    );
    return NextResponse.json({
      hash: result.hash,
      localUrl: `/api/cache/${result.hash}`,
      created: result.created,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
