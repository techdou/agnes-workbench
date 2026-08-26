// 缓存代理:GET 按 hash 取本地文件(流式 + Range),PATCH 切换收藏,DELETE 删除单条
// 需登录,严格校验 (userId, hash) 所有权 —— 用户 A 不能读/改/删 B 的缓存
import { NextRequest, NextResponse } from 'next/server';
import {
  getEntryByHashAdmin,
  getEntryByUserHash,
  setFavorited,
  deleteEntryByHash,
  LIBRARY_DIR,
  assertSafeLocalPath,
} from '@/lib/cache';
import { getSession, isSameOrigin } from '@/lib/auth-guard';
import fsp from 'fs/promises';
import { createReadStream } from 'fs';
import { Readable } from 'stream';
import path from 'path';

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=31536000, immutable',
  'Accept-Ranges': 'bytes',
  'X-Content-Type-Options': 'nosniff',
} as const;

type RouteContext = {
  params: Promise<{ hash: string }>;
};

// GET /api/cache/[hash] —— 返回缓存的文件;?meta=1 返回 metadata(含 favorited)
// [Perf] 流式返回(fs.createReadStream → Web ReadableStream)+ Range/206:
// 此前 fs.readFile 把最大 200MB 的视频整个 buffer 进内存,
// <video> 拖进度条也只能全量重拉。
export async function GET(req: NextRequest, ctx: RouteContext) {
  try {
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }

    const { hash } = await ctx.params;
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }

    // 管理员可读任意媒体;普通用户严格按 (userId, hash) 校验
    const isAdmin = session.user.role === 'ADMIN';
    const entry = isAdmin
      ? await getEntryByHashAdmin(hash)
      : await getEntryByUserHash(session.user.id, hash);
    if (!entry) {
      return NextResponse.json({ error: `hash ${hash} 未找到` }, { status: 404 });
    }

    // ?meta=1:只返回 metadata(给 FavoriteButton 查初始收藏状态用)
    if (req.nextUrl.searchParams.get('meta') === '1') {
      return NextResponse.json({ favorited: !!entry.favorited });
    }

    assertSafeLocalPath(entry.localPath);
    const fullPath = path.join(LIBRARY_DIR, entry.localPath);
    if (!fullPath.startsWith(LIBRARY_DIR + path.sep) && fullPath !== LIBRARY_DIR) {
      return NextResponse.json({ error: '非法路径' }, { status: 400 });
    }

    const stat = await fsp.stat(fullPath);
    const ext = path.extname(entry.localPath).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';

    // Range 支持:bytes=start-end / bytes=start- / bytes=-suffix
    const rangeHeader = req.headers.get('range');
    if (rangeHeader) {
      const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
      if (m && (m[1] || m[2])) {
        let start = m[1] ? parseInt(m[1], 10) : 0;
        let end = m[2] ? parseInt(m[2], 10) : stat.size - 1;
        // suffix 形式(bytes=-N:最后 N 字节)
        if (!m[1] && m[2]) start = Math.max(0, stat.size - parseInt(m[2], 10));
        end = Math.min(end, stat.size - 1);
        if (start > end || start >= stat.size) {
          return new NextResponse(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${stat.size}` },
          });
        }
        const stream = Readable.toWeb(
          createReadStream(fullPath, { start, end })
        ) as unknown as ReadableStream;
        return new NextResponse(stream, {
          status: 206,
          headers: {
            ...CACHE_HEADERS,
            'Content-Type': mime,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          },
        });
      }
    }

    const stream = Readable.toWeb(
      createReadStream(fullPath)
    ) as unknown as ReadableStream;
    return new NextResponse(stream, {
      headers: {
        ...CACHE_HEADERS,
        'Content-Type': mime,
        'Content-Length': String(stat.size),
      },
    });
  } catch (e: unknown) {
    // fs 错误消息带内部绝对路径,不透传给客户端;完整错误进服务端日志
    console.error('[cache GET] 读取缓存文件失败:', e);
    return NextResponse.json({ error: '读取缓存文件失败' }, { status: 500 });
  }
}

// PATCH /api/cache/[hash] —— 切换收藏状态
// body: { favorited: boolean }
// 严格按 (userId, hash) 所有权校验:用户只能改自己名下的
// [H3] 同源校验已在 proxy 层统一拦截,这里保留作为纵深防御
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string }> }
) {
  try {
    if (!isSameOrigin(req)) {
      return NextResponse.json({ error: '跨站请求被拒绝' }, { status: 403 });
    }
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }
    const { hash } = await params;
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }
    const body = await req.json().catch(() => ({}));
    const favorited = body.favorited;
    if (typeof favorited !== 'boolean') {
      return NextResponse.json({ error: 'favorited 必须是 boolean' }, { status: 400 });
    }
    // Prisma 在 (userId, hash) 不存在时抛 P2025,转 404
    const entry = await setFavorited(session.user.id, hash, favorited);
    return NextResponse.json({
      hash: entry.hash,
      favorited: entry.favorited,
      favoritedAt: entry.favoritedAt,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /未找到|P2025/.test(msg) ? 404 : 500;
    return NextResponse.json({ error: status === 404 ? 'hash 未找到' : '操作失败' }, { status });
  }
}

// DELETE /api/cache/[hash] —— [F5] 删除单条缓存(用户自己的 DB 行;
// 物理文件仅当无其他用户引用时才删)。画布上引用该文件的节点会显示裂图,
// 由调用方(UI)确认后调用。
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string }> }
) {
  try {
    if (!isSameOrigin(req)) {
      return NextResponse.json({ error: '跨站请求被拒绝' }, { status: 403 });
    }
    const session = await getSession();
    if (!session?.user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }
    const { hash } = await params;
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }
    await deleteEntryByHash(hash, session.user.id);
    return NextResponse.json({ hash, deleted: true });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /未找到|P2025/.test(msg) ? 404 : 500;
    return NextResponse.json({ error: status === 404 ? 'hash 未找到' : '删除失败' }, { status });
  }
}
