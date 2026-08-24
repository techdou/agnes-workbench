// 本地缓存管理 —— 把 Agnes 返回的外部 URL 下载到本地磁盘
// library/manifest.json 记录映射,前端通过 /api/cache/[hash] 同源访问
//
// 安全措施:
//   - SSRF 白名单:只允许缓存 Agnes 域名资源
//   - DNS rebinding 防护:fetch 前 dns.lookup 预解析,所有 IP 必须不在内网段
//   - 路径遍历防护:所有写入路径校验不越出 library 目录
//   - 文件大小上限:防止大视频 OOM
//   - manifest 写锁:串行化 manifest 读写,防止并发覆盖丢数据

import fs from 'fs/promises';
import { createWriteStream } from 'fs';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import path from 'path';
import dns from 'dns';

const LIBRARY_DIR = path.join(process.cwd(), 'library');
const IMAGES_DIR = path.join(LIBRARY_DIR, 'images');
const VIDEOS_DIR = path.join(LIBRARY_DIR, 'videos');
const MANIFEST_PATH = path.join(LIBRARY_DIR, 'manifest.json');

// 单文件最大 200MB(视频可能较大),超过拒绝,防止 OOM
const MAX_FILE_SIZE = 200 * 1024 * 1024;
// 下载总时长上限(覆盖 headers + 重定向 + body 读取全程)
// 此前每跳 30s 超时在拿到响应头后就 clear,body 读取阶段零超时,
// 慢滴响应可无限挂住。200MB 慢网约 2-3 分钟,5 分钟足够宽裕。
const DOWNLOAD_TIMEOUT_MS = 300000;

// ---------- SSRF 防护 ----------

// 只允许缓存 Agnes 相关域名。
// 优先读 env AGNES_SSRF_ALLOW_SUFFIXES(逗号分隔),没配用默认。
// 这样生产扩充域名不用改代码
const DEFAULT_ALLOWED_HOST_SUFFIXES = ['agnes-ai.com', 'agnesai.com'];
function getAllowedHostSuffixes(): string[] {
  const fromEnv = process.env.AGNES_SSRF_ALLOW_SUFFIXES;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }
  return DEFAULT_ALLOWED_HOST_SUFFIXES;
}

/**
 * 判断 IP 是否内网/本机/元数据地址
 * 覆盖:IPv4 私有段 + 环回 + 链路本地 + 元数据 + IPv6 环回/内网
 */
function isPrivateIp(ip: string): boolean {
  // IPv6
  if (ip.includes(':')) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||                     // 环回
      lower === '::' ||                      // 未指定
      lower.startsWith('fe80:') ||           // 链路本地
      lower.startsWith('fc') || lower.startsWith('fd') || // ULA 本地唯一
      lower.startsWith('::ffff:') && isPrivateIp(lower.slice('::ffff:'.length)) // IPv4-mapped
    );
  }
  // IPv4
  if (
    /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|100\.6[4-9]\.|100\.[7-9]\d\.|100\.1[01]\d\.|100\.12[0-7]\.)/.test(ip) ||
    ip.endsWith('.0.0.0') // 泛播兜底
  ) {
    return true;
  }
  return false;
}

/**
 * 校验外部 URL 是否安全可缓存(域名白名单 + 协议 + 内网段)
 */
function assertSafeUrl(raw: string): void {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`非法 URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`仅允许 http(s) 协议,当前 ${u.protocol}`);
  }
  const host = u.hostname.toLowerCase();
  // 拒绝 localhost 和常见内网/元数据地址(域名形态)
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host)
  ) {
    throw new Error(`禁止访问内网/本地地址: ${host}`);
  }
  // 域名白名单
  const allowed = getAllowedHostSuffixes();
  const ok = allowed.some((s) => host === s || host.endsWith('.' + s));
  if (!ok) {
    throw new Error(`仅允许缓存 Agnes 域名资源,当前域名: ${host}`);
  }
}

/**
 * DNS rebinding 防护:fetch 前预解析所有 A/AAAA 记录,
 * 任一解析到内网/元数据 IP 就拒绝。
 *
 * 说明:Node fetch(基于 undici)每次连接会重新解析 DNS,纯 TOCTOU 窗口无法 100% 消除,
 * 但预解析可以把"攻击者控制 DNS 在校验后切到内网"的窗口收窄到毫秒级,
 * 配合上面的域名白名单 + 内网段校验,实际利用门槛非常高。
 */
async function assertSafeDns(hostname: string): Promise<void> {
  // all: true 返回所有记录,verifier 想全检
  let addrs: string[];
  try {
    const result = await dns.promises.lookup(hostname, { all: true });
    addrs = result.map((r) => r.address);
  } catch (e) {
    throw new Error(`DNS 解析失败 ${hostname}: ${(e as Error).message}`);
  }
  if (addrs.length === 0) {
    throw new Error(`DNS 无解析结果: ${hostname}`);
  }
  for (const ip of addrs) {
    if (isPrivateIp(ip)) {
      throw new Error(`域名 ${hostname} 解析到内网地址 ${ip},拒绝缓存`);
    }
  }
}

/**
 * 校验本地路径不越出 library 目录(防路径遍历)
 */
function assertSafeLocalPath(localPath: string): void {
  const full = path.resolve(LIBRARY_DIR, localPath);
  if (full !== LIBRARY_DIR && !full.startsWith(LIBRARY_DIR + path.sep)) {
    throw new Error(`非法本地路径: ${localPath}`);
  }
}

// ---------- manifest 写锁(单进程内串行化) ----------

// inFlight 防同一 URL 并发;manifestLock 防不同 URL 并发写 manifest 互相覆盖
const inFlight = new Map<string, Promise<CacheResult>>();
let manifestLock = Promise.resolve();

/**
 * 串行化对 manifest 的读-改-写操作,避免并发覆盖
 */
export async function withManifestLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = manifestLock;
  let release!: () => void;
  manifestLock = new Promise<void>((r) => (release = r));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

// ---------- 类型 ----------

export interface ManifestEntry {
  hash: string;
  originalUrl: string;
  localPath: string; // 相对 library 的路径,如 images/abc.png
  type: 'image' | 'video';
  prompt?: string;
  createdAt: string;
  projectId?: string; // 归属项目(画廊按项目隔离)
  favorited?: boolean; // ★ 是否收藏(全局画廊用)
  favoritedAt?: string; // 收藏时间(用于跨项目排序)
}

export interface Manifest {
  entries: Record<string, ManifestEntry>;
}

async function ensureDirs() {
  await fs.mkdir(IMAGES_DIR, { recursive: true });
  await fs.mkdir(VIDEOS_DIR, { recursive: true });
}

export async function loadManifest(): Promise<Manifest> {
  try {
    const raw = await fs.readFile(MANIFEST_PATH, 'utf-8');
    return JSON.parse(raw) as Manifest;
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    // ENOENT = 首次运行,正常返回空;
    // 其他错误(parse 失败/读损坏)先把坏文件改名备份再返回空 ——
    // 否则空态会被下一个写操作固化为"只剩 1 条"的 manifest,全部条目永久丢失
    if (err.code !== 'ENOENT') {
      const backup = `${MANIFEST_PATH}.corrupt-${Date.now()}`;
      try {
        await fs.rename(MANIFEST_PATH, backup);
        console.error(`[cache] manifest 损坏,已备份到 ${backup}`);
      } catch {
        /* 备份失败也继续返回空态 */
      }
    }
    return { entries: {} };
  }
}

// [Robust] 原子写:tmp + rename。
// 此前直接 fs.writeFile,进程在写入中途被杀(Ctrl+C/断电)会留下截断的 JSON,
// 下一个写操作读到空 manifest 再写回 → 全部条目的 projectId/favorited 永久丢失。
// rename 在同目录内是原子操作,读者要么看到旧文件要么看到完整新文件。
export async function saveManifest(m: Manifest) {
  await ensureDirs();
  const tmp = `${MANIFEST_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(m, null, 2), 'utf-8');
  await fs.rename(tmp, MANIFEST_PATH);
}

// 简单 hash(不追求密码学强度,URL 去重够用)
async function hashUrl(url: string): Promise<string> {
  const { createHash } = await import('crypto');
  return createHash('sha1').update(url).digest('hex').slice(0, 16);
}

function extFromUrl(url: string, fallback: string): string {
  const m = url.match(/\.(png|jpg|jpeg|webp|gif|mp4|webm|mov)(\?|$)/i);
  return m ? `.${m[1].toLowerCase()}` : fallback;
}

export interface CacheResult {
  hash: string;
  localPath: string;
  fullPath: string;
  created: boolean; // true = 本次新下载,false = 已存在
}

// 把外部 URL 下载到本地,返回本地相对路径。已存在则直接复用。
// 并发安全:同一 URL 的并发请求会复用同一个 in-flight Promise;
// 不同 URL 的并发请求通过 manifestLock 串行化 manifest 写入。
export async function cacheExternalUrl(
  url: string,
  type: 'image' | 'video',
  prompt?: string,
  projectId?: string
): Promise<CacheResult> {
  const key = `${type}:${url}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const p = doCache(url, type, prompt, projectId).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

// 实际下载逻辑(被并发锁包裹)
// [Perf+Robust] 下载(网络 IO,可能数十秒~分钟级)在 manifest 锁**外**执行,
// 锁只包 manifest 的读-改-写(毫秒级)。此前整个下载圈在锁内,一个大视频的
// 慢滴响应能让收藏 PATCH/上传/列表全部排队,缓存层整体假死。
// 同 URL 重复下载由 inFlight 去重 + 锁内二次查重双保险。
async function doCache(
  url: string,
  type: 'image' | 'video',
  prompt?: string,
  projectId?: string
): Promise<CacheResult> {
  // [S1] SSRF 校验:下载前先验域名
  assertSafeUrl(url);
  const hash = await hashUrl(url);

  // 快速路径:锁内查已缓存,命中直接复用(无网络开销)
  const existing = await withManifestLock(async () => {
    const manifest = await loadManifest();
    const entry = manifest.entries[hash];
    if (entry) {
      assertSafeLocalPath(entry.localPath); // 防御性:读出来也校验
      return {
        hash,
        localPath: entry.localPath,
        fullPath: path.join(LIBRARY_DIR, entry.localPath),
        created: false,
      } as CacheResult;
    }
    return null;
  });
  if (existing) return existing;

  await ensureDirs();

  // ---- 锁外:DNS 预解析 + 下载(重定向手动跟随,每跳重新跑 SSRF + DNS 校验) ----
  await assertSafeDns(new URL(url).hostname);

  // abort 信号覆盖整个下载周期(headers + 重定向 + body 读取全程)
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  let tmpPath: string | undefined;
  try {
    let resp = await fetch(url, { signal: controller.signal, redirect: 'manual' });

    let hops = 0;
    while (resp.status >= 300 && resp.status < 400 && resp.headers.get('location') && hops < 5) {
      const redirectUrl = new URL(resp.headers.get('location')!, url).href;
      assertSafeUrl(redirectUrl);
      await assertSafeDns(new URL(redirectUrl).hostname);
      resp = await fetch(redirectUrl, { signal: controller.signal, redirect: 'manual' });
      url = redirectUrl;
      hops++;
    }
    if (resp.status >= 300 && resp.status < 400) {
      throw new Error('下载失败: 重定向次数超过 5 次,疑似无限重定向');
    }
    if (!resp.ok) {
      throw new Error(`下载失败: HTTP ${resp.status}`);
    }
    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > MAX_FILE_SIZE) {
      throw new Error(`文件过大(${(contentLength / 1024 / 1024).toFixed(1)}MB),超过 ${MAX_FILE_SIZE / 1024 / 1024}MB 限制`);
    }

    const ext = extFromUrl(url, type === 'image' ? '.png' : '.mp4');
    const subdir = type === 'image' ? 'images' : 'videos';
    const localPath = `${subdir}/${hash}${ext}`;
    assertSafeLocalPath(localPath);
    const fullPath = path.join(LIBRARY_DIR, localPath);
    // 先写 .part 半成品,锁内确认后再 rename 到正式路径
    // (中断/失败留下的是 .part 而不是残缺正式文件)
    tmpPath = `${fullPath}.part`;

    // 流式写盘:pipeline(背压自动处理)+ 大小限制 Transform。
    // 此前把全部 chunk 收进内存再 concat,200MB 视频峰值占 200MB 内存。
    let received = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > MAX_FILE_SIZE) {
          cb(new Error(`文件过大(已下载 ${(received / 1024 / 1024).toFixed(1)}MB),超过 ${MAX_FILE_SIZE / 1024 / 1024}MB 限制`));
          return;
        }
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(resp.body as unknown as import('stream/web').ReadableStream),
      limiter,
      createWriteStream(tmpPath),
      { signal: controller.signal }
    );

    // ---- 锁内:二次查重(并发期间可能有人写了同 hash)→ rename + 写 manifest ----
    return await withManifestLock(async () => {
      const fresh = await loadManifest();
      const prior = fresh.entries[hash];
      if (prior) {
        // 别人已写入:丢弃本次下载,复用已有条目
        await fs.unlink(tmpPath!).catch(() => {});
        return {
          hash,
          localPath: prior.localPath,
          fullPath: path.join(LIBRARY_DIR, prior.localPath),
          created: false,
        } as CacheResult;
      }
      await fs.rename(tmpPath!, fullPath);
      tmpPath = undefined; // 已 rename,catch 不需要再清理
      fresh.entries[hash] = {
        hash,
        originalUrl: url,
        localPath,
        type,
        prompt,
        createdAt: new Date().toISOString(),
        projectId,
      };
      await saveManifest(fresh);
      return { hash, localPath, fullPath, created: true } as CacheResult;
    });
  } catch (e) {
    // 失败清理 .part 半成品(锁内已被 rename 的情况除外)
    if (tmpPath) await fs.unlink(tmpPath).catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 根据 hash 取 manifest 条目(无所有权校验)
// [H4] 警告:此函数不区分用户。main 分支单机无用户概念,可直接用;
// 多用户部署必须改用 getEntryByUserHash(userId, hash) 或在 route 层加 admin 校验。
export async function getEntryByHash(hash: string): Promise<ManifestEntry | undefined> {
  const manifest = await loadManifest();
  return manifest.entries[hash];
}

/**
 * [M1] 迁移辅助:给所有 favorited=true 但没有 favoritedAt 的老条目回填时间
 * 避免 listEntries 排序时新老混排无意义。
 * 用 createdAt 作为 fallback(无法精确知道实际收藏时刻,但比无值好)
 */
export async function backfillFavoritedAt(): Promise<number> {
  return withManifestLock(async () => {
    const manifest = await loadManifest();
    let count = 0;
    for (const entry of Object.values(manifest.entries)) {
      if (entry.favorited && !entry.favoritedAt) {
        entry.favoritedAt = entry.createdAt;
        count++;
      }
    }
    if (count > 0) await saveManifest(manifest);
    return count;
  });
}

// 列出条目(按时间倒序)
// - projectId 过滤本项目归档
// - onlyFavorited 只看收藏(跨项目,用于 /gallery)
export async function listEntries(
  projectId?: string,
  onlyFavorited?: boolean
): Promise<ManifestEntry[]> {
  const manifest = await loadManifest();
  return filterAndSortEntries(Object.values(manifest.entries), { projectId, onlyFavorited });
}

/**
 * 纯函数:过滤 + 排序 manifest 条目(抽出来便于单测)
 * - projectId 过滤本项目归档
 * - onlyFavorited 只看收藏(跨项目,用于 /gallery)
 * - 收藏视图按 favoritedAt 排序,普通视图按 createdAt;favoritedAt 缺失 fallback 到 createdAt
 */
export function filterAndSortEntries(
  entries: ManifestEntry[],
  opts: { projectId?: string; onlyFavorited?: boolean } = {}
): ManifestEntry[] {
  let result = [...entries];
  if (opts.projectId) {
    result = result.filter((e) => e.projectId === opts.projectId);
  }
  if (opts.onlyFavorited) {
    result = result.filter((e) => e.favorited === true);
  }
  const sortKey = opts.onlyFavorited ? 'favoritedAt' : 'createdAt';
  return result.sort((a, b) => {
    const ta = new Date((a[sortKey] as string | undefined) || a.createdAt).getTime();
    const tb = new Date((b[sortKey] as string | undefined) || b.createdAt).getTime();
    return tb - ta;
  });
}

/**
 * 切换某条目的收藏状态(给 PATCH /api/cache/[hash] 用)
 * 返回切换后的状态;若条目不存在抛错
 */
export async function setFavorited(
  hash: string,
  favorited: boolean
): Promise<ManifestEntry> {
  return withManifestLock(async () => {
    const manifest = await loadManifest();
    const entry = manifest.entries[hash];
    if (!entry) throw new Error(`hash ${hash} 未找到,无法切换收藏`);
    entry.favorited = favorited;
    entry.favoritedAt = favorited ? new Date().toISOString() : undefined;
    await saveManifest(manifest);
    return entry;
  });
}

/**
 * 把同源 URL(/api/cache/xxx)转成 data URL(base64)
 * 让 Agnes API 能"看到"本地图片/上传图片(因为 Agnes 服务器无法访问 localhost)
 * [C1] 只对图片转 base64,视频文件太大不转;加 10MB 上限防 OOM
 *
 * [Robust] 失败路径显性化:此前条目缺失/超限/读失败都静默把 /api/cache/xxx
 * 原样传给上游(Agnes 服务器访问不到 localhost 路径)——结果是上游报模糊错误,
 * 或上游忽略该图直接生成(用户以为参考图生效了)。现在直接抛明确错误。
 */
const MAX_BASE64_SIZE = 10 * 1024 * 1024; // 10MB(base64 后约 13MB,安全)
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);

export async function resolveLocalImages(urls: string[]): Promise<string[]> {
  const result: string[] = [];
  for (const url of urls) {
    // 非本站缓存 URL(上游外链/已是 data URL)直接透传
    if (!url.startsWith('/api/cache/')) {
      result.push(url);
      continue;
    }
    const hash = url.replace('/api/cache/', '');
    // hash 非法 = 不是我们的缓存格式,按原样透传(防御性,正常流程到不了)
    if (!/^[0-9a-f]{1,32}$/.test(hash)) {
      result.push(url);
      continue;
    }

    const entry = await getEntryByHash(hash);
    if (!entry) {
      throw new Error(`本地缓存条目不存在(${hash}),图片文件可能已被清理,请重新生成或上传`);
    }

    const ext = path.extname(entry.localPath).toLowerCase();
    // [C1] 视频文件不转 base64(太大,且 Agnes 参考图不需要视频)
    if (VIDEO_EXTS.has(ext)) {
      throw new Error('参考图不能是视频文件(请检查连线上游是否为视频节点)');
    }
    // 只转图片格式
    if (!IMAGE_EXTS.has(ext)) {
      throw new Error(`不支持的参考图格式(${ext}),仅支持 PNG/JPEG/WebP/GIF`);
    }

    const fullPath = path.join(LIBRARY_DIR, entry.localPath);
    const stat = await fs.stat(fullPath);
    // [C1] 大小上限,防 OOM —— 显性报错而非静默丢图
    if (stat.size > MAX_BASE64_SIZE) {
      throw new Error(`参考图过大(${(stat.size / 1024 / 1024).toFixed(1)}MB),发送给上游的上限为 ${MAX_BASE64_SIZE / 1024 / 1024}MB,请压缩后重新上传`);
    }

    const buf = await fs.readFile(fullPath);
    const mime = ext === '.png' ? 'image/png'
      : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
      : ext === '.webp' ? 'image/webp'
      : ext === '.gif' ? 'image/gif' : 'image/png';
    result.push(`data:${mime};base64,${buf.toString('base64')}`);
  }
  return result;
}

// 导出供路由层使用
export { LIBRARY_DIR, assertSafeLocalPath };

// ---------- [F5] 存储管理:统计 / 单条删除 / 批量清理 ----------

export interface StorageStats {
  totalBytes: number;
  imagesBytes: number;
  videosBytes: number;
  uploadsBytes: number;
  entryCount: number;
  imageCount: number;
  videoCount: number;
  orphanFiles: number; // 磁盘上有但 manifest 没记录的文件(下载中断的 .part 已排除)
  manifestBytes: number;
}

async function dirStats(dir: string): Promise<{ bytes: number; files: number }> {
  try {
    const names = await fs.readdir(dir);
    let bytes = 0;
    let files = 0;
    for (const name of names) {
      if (name.endsWith('.part')) continue; // 半成品不计入
      const st = await fs.stat(path.join(dir, name)).catch(() => null);
      if (st?.isFile()) {
        bytes += st.size;
        files++;
      }
    }
    return { bytes, files };
  } catch {
    return { bytes: 0, files: 0 };
  }
}

export async function getStorageStats(): Promise<StorageStats> {
  const [imgs, vids, ups, manifestStat] = await Promise.all([
    dirStats(IMAGES_DIR),
    dirStats(VIDEOS_DIR),
    dirStats(path.join(LIBRARY_DIR, 'uploads')),
    fs.stat(MANIFEST_PATH).catch(() => null),
  ]);
  const manifest = await loadManifest();
  const entries = Object.values(manifest.entries);
  const diskFiles = imgs.files + vids.files + ups.files;
  return {
    totalBytes: imgs.bytes + vids.bytes + ups.bytes,
    imagesBytes: imgs.bytes,
    videosBytes: vids.bytes,
    uploadsBytes: ups.bytes,
    entryCount: entries.length,
    imageCount: entries.filter((e) => e.type === 'image').length,
    videoCount: entries.filter((e) => e.type === 'video').length,
    orphanFiles: Math.max(0, diskFiles - entries.length),
    manifestBytes: manifestStat?.size ?? 0,
  };
}

// 删除单条:锁内删 manifest 条目 + 磁盘文件。
// 先落 manifest 再删文件——失败留下的孤儿文件比"manifest 已删但文件还在"好处理。
export async function deleteEntryByHash(hash: string): Promise<ManifestEntry> {
  return withManifestLock(async () => {
    const manifest = await loadManifest();
    const entry = manifest.entries[hash];
    if (!entry) throw new Error(`hash ${hash} 未找到`);
    assertSafeLocalPath(entry.localPath);
    delete manifest.entries[hash];
    await saveManifest(manifest);
    await fs.unlink(path.join(LIBRARY_DIR, entry.localPath)).catch(() => {});
    return entry;
  });
}

// 批量清理未收藏条目(可限定项目),返回删除数量与释放字节数
export async function pruneUnfavorited(projectId?: string): Promise<{ count: number; bytes: number }> {
  const manifest = await loadManifest();
  const victims = Object.values(manifest.entries).filter(
    (e) => !e.favorited && (!projectId || e.projectId === projectId)
  );
  let bytes = 0;
  for (const e of victims) {
    const st = await fs.stat(path.join(LIBRARY_DIR, e.localPath)).catch(() => null);
    if (st) bytes += st.size;
  }
  for (const e of victims) {
    await deleteEntryByHash(e.hash).catch(() => {});
  }
  return { count: victims.length, bytes };
}
