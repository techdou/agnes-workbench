// 图片上传代理 —— 接收 multipart 文件,存到 library/uploads/,写入 DB MediaAsset
// 需登录,上传的图归属于当前用户
// 复用 cache 机制:上传图也进 DB,前端通过 /api/cache/[hash] 访问
// 这样上传图和生成图走同一套缓存代理,下游节点无感知

import { NextRequest, NextResponse } from 'next/server';
import { LIBRARY_DIR, assertSafeLocalPath } from '@/lib/cache';
import { prisma } from '@/lib/prisma';
import { requireUser, isAuthError } from '@/lib/auth-guard';
import { isSameOrigin, sameOriginReject } from '@/lib/http-guards';
import fs from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';

const UPLOADS_DIR_NAME = 'uploads';
const MAX_UPLOAD_SIZE = 20 * 1024 * 1024; // 20MB

const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const ACCEPTED_EXTS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

// PNG/JPEG/GIF/WebP 魔数(声明 MIME 可伪造,内容校验才可信)
const MAGIC: { mime: string; bytes: number[] }[] = [
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  // WebP: "RIFF" + 长度4B + "WEBP"
  { mime: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46] },
];

function detectMime(buf: Buffer): string | null {
  for (const m of MAGIC) {
    if (m.bytes.every((b, i) => buf[i] === b)) {
      if (m.mime === 'image/webp' && buf.toString('ascii', 8, 12) !== 'WEBP') continue;
      return m.mime;
    }
  }
  return null;
}

export async function POST(req: NextRequest) {
  try {
    // 同源校验(CSRF 防护)在前,鉴权在后
    if (!isSameOrigin(req)) return sameOriginReject();
    const session = await requireUser();
    if (isAuthError(session)) return session;

    const formData = await req.formData();
    const file = formData.get('file');

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: '未收到文件(file 字段必填)' }, { status: 400 });
    }
    if (!ACCEPTED_TYPES.has(file.type)) {
      return NextResponse.json(
        { error: `不支持的文件类型: ${file.type},仅支持 PNG/JPEG/WebP/GIF` },
        { status: 400 }
      );
    }
    if (file.size > MAX_UPLOAD_SIZE) {
      return NextResponse.json(
        { error: `文件过大(${(file.size / 1024 / 1024).toFixed(1)}MB),上限 ${MAX_UPLOAD_SIZE / 1024 / 1024}MB` },
        { status: 400 }
      );
    }

    const buf = Buffer.from(await file.arrayBuffer());

    // [S] 魔数校验:声明 MIME 可伪造,校验文件头防"伪图片"字节
    const detected = detectMime(buf);
    if (!detected || detected !== file.type) {
      return NextResponse.json(
        { error: `文件内容与声明的类型不符(检测为 ${detected || '未知格式'}),仅支持 PNG/JPEG/WebP/GIF` },
        { status: 400 }
      );
    }

    // 用文件内容 hash 做文件名(去重:同一张图上传多次只存一份)
    const hash = createHash('sha1').update(buf).digest('hex').slice(0, 16);
    const ext = ACCEPTED_EXTS[file.type] || '.png';
    const localPath = `${UPLOADS_DIR_NAME}/${hash}${ext}`;
    assertSafeLocalPath(localPath);
    const fullPath = path.join(LIBRARY_DIR, localPath);

    // 写入文件(hash 去重:已存在就不重复写)
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    try {
      await fs.access(fullPath);
    } catch {
      await fs.writeFile(fullPath, buf);
    }

    // 写 DB(按 [userId, hash] 唯一约束 upsert 防并发)
    await prisma.mediaAsset.upsert({
      where: { userId_hash: { userId: session.user.id, hash } },
      create: {
        hash,
        originalUrl: `upload://${localPath}`,
        localPath,
        type: 'image',
        prompt: 'Uploaded image',
        userId: session.user.id,
      },
      update: {}, // 已存在不更新
    });

    return NextResponse.json({
      hash,
      localUrl: `/api/cache/${hash}`,
      size: file.size,
      type: file.type,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
