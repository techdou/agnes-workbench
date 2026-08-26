// 工作流导入导出 —— JSON 文件格式,便于分享和复用
// 导出:把项目(nodes + edges + meta)下载为 .json
// 导入:解析 .json,校验格式,生成新项目
// [F7] 分享链接:工作流 base64url 编码进 URL hash,零后端分享

import type { Edge, Node } from '@xyflow/react';
import type { Project } from './db';
import { NODE_METADATA } from './node-metadata';
import { getLanguage } from './settings';
import { t } from './i18n';

// ---------- 导出格式 ----------

export interface WorkflowExport {
  format: 'phosphor-workflow';
  version: 1;
  exportedAt: string;
  name: string;
  nodes: Node[];
  edges: Edge[];
}

// ---------- 导出 ----------

/**
 * 把项目导出为 JSON 文件并触发下载
 */
export function exportWorkflow(project: Pick<Project, 'name' | 'nodes' | 'edges'>): void {
  const data: WorkflowExport = {
    format: 'phosphor-workflow',
    version: 1,
    exportedAt: new Date().toISOString(),
    name: project.name,
    nodes: cleanNodes(project.nodes),
    edges: project.edges,
  };

  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  // 文件名:项目名 + 日期,清理非法字符
  const safeName = project.name.replace(/[<>:"/\\|?*]/g, '_').slice(0, 40) || 'workflow';
  const date = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}-${date}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// 剔除节点里不可序列化的字段(如 onRun 回调)
function cleanNodes(nodes: Node[]): Node[] {
  return nodes.map((n) => {
    const d = { ...n.data } as Record<string, unknown>;
    delete d.onRun;
    delete d.onUpdate;
    return { ...n, data: d };
  });
}

// ---------- 导入 ----------

export interface ImportResult {
  ok: boolean;
  project?: Pick<Project, 'name' | 'nodes' | 'edges'>;
  error?: string;
  warnings?: string[]; // [F7+校验强化] 结构修复提示(剔除非法节点/悬空边等)
}

// [校验强化] 逐节点结构校验 + 归一:
// - type 必须是已知节点类型(未知剔除)
// - data 必须是对象(缺失补 {status:'idle'}),剔除函数字段,归一非法 status
// - edges 剔除悬空(引用被剔除节点的边)
// 此前 data.nodes as Node[] 裸断言,畸形 JSON 直接进画布导致节点组件抛 TypeError
function validateWorkflowData(data: unknown): ImportResult {
  const warnings: string[] = [];
  if (typeof data !== 'object' || data === null) {
    return { ok: false, error: t('toast.importFailed') };
  }
  const d = data as Record<string, unknown>;
  if (d.format !== 'phosphor-workflow' || !Array.isArray(d.nodes) || !Array.isArray(d.edges)) {
    return { ok: false, error: t('toast.importFailed') };
  }
  const validTypes = new Set<string>(NODE_METADATA.map((m) => m.type));
  const validStatus = new Set(['idle', 'running', 'done', 'error']);

  const keptNodes: Node[] = [];
  let droppedNodes = 0;
  for (const raw of d.nodes) {
    if (typeof raw !== 'object' || raw === null) { droppedNodes++; continue; }
    const n = raw as Record<string, unknown>;
    if (typeof n.id !== 'string' || !validTypes.has(n.type as string)) { droppedNodes++; continue; }
    let data2 = n.data;
    if (typeof data2 !== 'object' || data2 === null) data2 = { status: 'idle' };
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data2 as Record<string, unknown>)) {
      if (k === 'onRun' || k === 'onUpdate') continue; // 函数字段不可序列化,剔除
      if (k === 'status' && !validStatus.has(v as string)) { cleaned.status = 'idle'; continue; }
      cleaned[k] = v;
    }
    if (typeof cleaned.status !== 'string') cleaned.status = 'idle';
    keptNodes.push({
      ...(n as unknown as Node),
      type: n.type as string,
      id: n.id,
      data: cleaned,
      selected: false,
    });
  }
  const keptIds = new Set(keptNodes.map((n) => n.id));
  const keptEdges: Edge[] = [];
  let droppedEdges = 0;
  for (const raw of d.edges) {
    if (typeof raw !== 'object' || raw === null) { droppedEdges++; continue; }
    const e = raw as Record<string, unknown>;
    if (typeof e.source !== 'string' || typeof e.target !== 'string' || !keptIds.has(e.source) || !keptIds.has(e.target)) {
      droppedEdges++;
      continue;
    }
    keptEdges.push({
      ...(e as unknown as Edge),
      selected: false,
    });
  }
  if (droppedNodes > 0) warnings.push(`已剔除 ${droppedNodes} 个无法识别的节点`);
  if (droppedEdges > 0) warnings.push(`已剔除 ${droppedEdges} 条悬空连线`);
  if (keptNodes.length === 0) {
    return { ok: false, error: t('toast.importFailed') };
  }
  return {
    ok: true,
    project: {
      name: typeof d.name === 'string' && d.name ? d.name : t('dashboard.untitled'),
      nodes: keptNodes,
      edges: keptEdges,
    },
    warnings,
  };
}

/**
 * 解析导入的 JSON 文件,校验格式
 */
export async function importWorkflow(file: File): Promise<ImportResult> {
  try {
    const text = await file.text();
    return validateWorkflowData(JSON.parse(text));
  } catch {
    return { ok: false, error: t('toast.importFailed') };
  }
}

// ---------- [F7] 分享链接(工作流编码进 URL hash) ----------

// 生成分享链接:JSON → UTF-8 bytes → base64url。
// 前端解码不发服务器,无 URL 长度服务端限制;但聊天工具对超长链接不友好,
// 超大工作流建议走文件导出(调用方按长度提示)。
export function encodeShareUrl(project: Pick<Project, 'name' | 'nodes' | 'edges'>): string {
  const payload: WorkflowExport = {
    format: 'phosphor-workflow',
    version: 1,
    exportedAt: new Date().toISOString(),
    name: project.name,
    nodes: cleanNodes(project.nodes),
    edges: project.edges,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}${location.pathname}#wf=${b64url}`;
}

// 从 location.hash 提取并解码工作流(无 wf 参数返回 null)
export function decodeShareHash(): ImportResult | null {
  const m = typeof location !== 'undefined' && location.hash.match(/[#&]wf=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    return validateWorkflowData(JSON.parse(json));
  } catch {
    return { ok: false, error: t('toast.importFailed') };
  }
}

// 分享链接编码后的字符数(调用方判断是否建议文件导出)
export function shareUrlLength(project: Pick<Project, 'name' | 'nodes' | 'edges'>): number {
  return encodeShareUrl(project).length;
}

// 语言占位引用(防止 tree-shake 移除 getLanguage import)
export { getLanguage };
