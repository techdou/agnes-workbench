// 存储管理 —— GET 统计,POST 清理未收藏条目
// [F5] library/ 只增不减曾无任何清理入口
// multi-user:GET/POST 均需登录,统计与清理都按 userId 隔离
import { NextRequest, NextResponse } from 'next/server';
import { getStorageStats, pruneUnfavorited } from '@/lib/cache';
import { getSession, isSameOrigin } from '@/lib/auth-guard';

export async function GET() {
  try {
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }
    const stats = await getStorageStats(session.user.id);
    return NextResponse.json(stats);
  } catch (e: unknown) {
    console.error('[storage GET] 统计失败:', e);
    return NextResponse.json({ error: '读取存储统计失败' }, { status: 500 });
  }
}

// POST { action: 'pruneUnfavorited', projectId?: string }
export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) {
      return NextResponse.json({ error: '跨站请求被拒绝' }, { status: 403 });
    }
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    if (body.action !== 'pruneUnfavorited') {
      return NextResponse.json({ error: `未知 action: ${body.action}` }, { status: 400 });
    }
    const projectId = typeof body.projectId === 'string' ? body.projectId : undefined;
    const result = await pruneUnfavorited(session.user.id, projectId);
    return NextResponse.json(result);
  } catch (e: unknown) {
    console.error('[storage POST] 清理失败:', e);
    return NextResponse.json({ error: '清理失败' }, { status: 500 });
  }
}
