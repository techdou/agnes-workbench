// HTTP 请求防护共享 util —— 同源校验(CSRF 防护)
//
// [S-HIGH] 背景:main 分支无用户系统,env AGNES_API_KEY 是服务端唯一资产。
// 跨站表单(enctype="text/plain" 可构造合法 JSON body,不触发 CORS 预检)
// 能借服务端之手烧配额/写磁盘,所以所有有副作用的 POST/PATCH 路由
// (生成、上传、缓存写入、收藏)入口处都要过这道闸。
//
// 判定规则:
//   - 无 Origin 头 → 放行(非浏览器客户端如 curl,无 CSRF 攻击面)
//   - 有 Origin → 必须与 Host 一致(浏览器同源 fetch 的 Origin 恒等于 Host)
import { NextRequest, NextResponse } from 'next/server';

export function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('host');
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function sameOriginReject(): NextResponse {
  return NextResponse.json({ error: '跨站请求被拒绝' }, { status: 403 });
}
