// 缓存代理:GET 按 hash 取本地文件(流式 + Range),PATCH 切换收藏
// (POST 缓存提交已统一到 /api/cache/item)
import { NextRequest, NextResponse } from 'next/server';
import { getEntryByHash, setFavorited, deleteEntryByHash, LIBRARY_DIR, assertSafeLocalPath } from '@/lib/cache';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';
import { Readable } from 'stream';
import { createReadStream } from 'fs';
import fsp from 'fs/promises';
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

// GET /api/cache/[hash] —— 返回缓存的文件;?meta=1 返回 metadata(含 favorited)
// [Perf] 流式返回(fs.createReadStream → Web ReadableStream):
// 之前 fs.readFile 把最大 200MB 的视频整个 buffer 进内存,并发看几个大视频
// 就是数百 MB 内存尖峰;流式 + Range 后 <video> 拖进度条只拉所需分片。
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string }> }
) {
  try {
    const { hash } = await params;
    // 防御:hash 只允许十六进制
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }
    const entry = await getEntryByHash(hash);
    if (!entry) {
      return NextResponse.json({ error: `hash ${hash} 未找到` }, { status: 404 });
    }

    // ?meta=1:只返回 metadata(给 FavoriteButton 查初始收藏状态用)
    if (req.nextUrl.searchParams.get('meta') === '1') {
      return NextResponse.json({ favorited: !!entry.favorited });
    }

    // [S3] 路径遍历防护:校验 localPath 没越出 library 目录
    assertSafeLocalPath(entry.localPath);
    const fullPath = path.join(LIBRARY_DIR, entry.localPath);
    // 二次校验 resolve 之后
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

// DELETE /api/cache/[hash] —— [F5] 删除单条缓存(文件 + manifest 条目)
// 画布上引用该文件的节点会显示裂图,由调用方(UI)确认后调用
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string }> }
) {
  try {
    if (!isSameOrigin(req)) return sameOriginReject();
    const { hash } = await params;
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }
    const entry = await deleteEntryByHash(hash);
    return NextResponse.json({ hash: entry.hash, deleted: true });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /未找到/.test(msg) ? 404 : 500;
    return NextResponse.json({ error: /未找到/.test(msg) ? msg : '删除失败' }, { status });
  }
}

// PATCH /api/cache/[hash] —— 切换收藏状态
// body: { favorited: boolean }
// [H3+S] 同源校验(共享 lib/http-guards):拒绝跨站构造的请求(CSRF 防护)
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string }> }
) {
  try {
    if (!isSameOrigin(req)) return sameOriginReject();
    const { hash } = await params;
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      return NextResponse.json({ error: '非法 hash' }, { status: 400 });
    }
    const body = await req.json().catch(() => ({}));
    const favorited = body.favorited;
    if (typeof favorited !== 'boolean') {
      return NextResponse.json({ error: 'favorited 必须是 boolean' }, { status: 400 });
    }
    const entry = await setFavorited(hash, favorited);
    return NextResponse.json({
      hash: entry.hash,
      favorited: entry.favorited,
      favoritedAt: entry.favoritedAt,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = /未找到/.test(msg) ? 404 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
