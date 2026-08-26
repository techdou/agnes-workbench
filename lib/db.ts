// 数据访问层 —— 项目走服务端 API(multi-user),用户子图模板走 IndexedDB(客户端个人数据)
//
// 项目 CRUD 接口签名与原 IndexedDB 版本保持一致,store.ts 改动最小;
// 所有项目请求携带 cookie(Auth.js session),服务端按 userId 隔离。
// [F6] 子图模板暂存浏览器 IndexedDB(换设备不跟随,后续可迁服务端)。

import type { Edge, Node } from '@xyflow/react';
import { get, set, del, entries, createStore } from 'idb-keyval';

// ---------- 数据结构(与 DB model 对齐) ----------

export interface Project {
  id: string;
  name: string;
  nodes: Node[];
  edges: Edge[];
  thumbnail?: string;
  createdAt: string;
  updatedAt: string;
}

// ---------- 项目 CRUD(走 /api/projects) ----------

export async function getAllProjects(): Promise<Project[]> {
  const resp = await fetch('/api/projects', { cache: 'no-store' });
  if (!resp.ok) throw new Error(`加载项目列表失败: ${resp.status}`);
  const data = await resp.json();
  // 列表 API 不返回 nodes/edges(太重),补上空数组保持类型一致
  return (data.projects as Project[]).map((p) => ({
    ...p,
    nodes: [],
    edges: [],
  }));
}

export async function getProject(id: string): Promise<Project | undefined> {
  const resp = await fetch(`/api/projects/${id}`, { cache: 'no-store' });
  if (!resp.ok) {
    if (resp.status === 404) return undefined;
    throw new Error(`加载项目失败: ${resp.status}`);
  }
  const data = await resp.json();
  return data.project as Project;
}

export async function saveProject(project: Project): Promise<void> {
  const resp = await fetch(`/api/projects/${project.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: project.name,
      nodes: project.nodes,
      edges: project.edges,
      thumbnail: project.thumbnail,
    }),
  });
  if (!resp.ok) throw new Error(`保存项目失败: ${resp.status}`);
}

export async function deleteProject(id: string): Promise<void> {
  const resp = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
  if (!resp.ok) throw new Error(`删除项目失败: ${resp.status}`);
}

// ---------- 创建项目(返回 server 生成的 id) ----------
// 可选带入初始 nodes/edges(模板/导入/复制 用)

export async function createProject(
  name: string,
  initial?: { nodes?: Node[]; edges?: Edge[] }
): Promise<Project> {
  const resp = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      nodes: initial?.nodes ?? [],
      edges: initial?.edges ?? [],
    }),
  });
  if (!resp.ok) throw new Error(`创建项目失败: ${resp.status}`);
  const data = await resp.json();
  return data.project as Project;
}

// ---------- 重命名项目(只改 name,不动画布) ----------

export async function renameProject(id: string, name: string): Promise<void> {
  const resp = await fetch(`/api/projects/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!resp.ok) throw new Error(`重命名项目失败: ${resp.status}`);
}

// ---------- [F6] 用户子图模板(IndexedDB,客户端个人数据) ----------

const templatesStore = createStore('phosphor-templates', 'kv');

export interface UserTemplate {
  id: string;
  name: string;
  nodes: Node[];
  edges: Edge[];
  createdAt: string;
}

export async function listTemplates(): Promise<UserTemplate[]> {
  const all = await entries(templatesStore);
  const templates: UserTemplate[] = [];
  for (const [, v] of all) {
    if (v) templates.push(v as UserTemplate);
  }
  templates.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return templates;
}

export async function saveTemplate(tpl: UserTemplate): Promise<void> {
  await set(tpl.id, tpl, templatesStore);
}

export async function deleteTemplate(id: string): Promise<void> {
  await del(id, templatesStore);
}
