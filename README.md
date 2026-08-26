# ◈ Phosphor Studio

> 基于 [Agnes AI](https://agnes-ai.com) 全模态 API 的节点式创作工作台 · ComfyUI 风格连线画布

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org)
[![React Flow](https://img.shields.io/badge/@xyflow/react-12-blue)](https://reactflow.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6)](https://www.typescriptlang.org/)
[![Vitest](https://img.shields.io/badge/Tests-83%20passed-brightgreen)](lib/__tests__/)
[![CI](https://github.com/techdou/agnes-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/techdou/agnes-workbench/actions/workflows/ci.yml)

通过拖拽节点、连线编排,一句话驱动 Agnes 的文本、图片、视频全模态生成能力。支持项目管理、工作流导入导出、多图参考融合、结构化 prompt 扩写（英文/中文输出可选）、★ 全局画廊收藏、移动端触屏适配、撤销/重做、中英双语、多用户隔离 + 管理后台。

## 🖼️ 演示

**亮色模式** — 跨模态流水线

![亮色模式](public/screenshots/demo-1.png)

**暗色模式** — 磷光工作室主题

![暗色模式](public/screenshots/demo-2.png)

---

## ✨ 功能特性

### 项目制管理

- **首页 Dashboard** — 项目卡片列表,缩略图 + 名称 + 时间,自动取画布首张生成图当缩略图
- **IndexedDB 持久化** — 数据存浏览器本地,容量充足,自动保存(1.5s 防抖)
- **工作流模板** — 3 个预置模板(文生图基础 / 图生视频 / 多图融合),一键创建
- **导入导出** — `.json` 格式,分享、复用、版本管理

### 节点系统(10 种)

| 节点 | 符号 | 能力 |
|------|------|------|
| 文本 | Τ | prompt 输入 + 结构化扩写(按目标类型选模板)+ 英文/中文输出可选 |
| 上传图片 | ↥ | 拖拽/点击上传本地图,hash 去重 |
| 文生图 | ℑ | 文本 → 图片 |
| 图生图 | ℜ | 多图参考融合编辑(支持 @节点引用) |
| 文生视频 | Ϝ | 文本 → 视频(异步) |
| 图生视频 | δ | 图片动画化 |
| 多图视频 | Σ | 多张参考图生成视频 |
| 关键帧 | Φ | 两图之间过渡动画 |
| 图片预览 | ▣ | 展示 + 下载 |
| 视频预览 | ▶ | 展示 + 下载 |

### 结构化 Prompt 扩写 + 输出语言

文本节点勾选「结构化扩写」后,按**目标类型**自动选模板生成专业 prompt(参照 [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/multimodal/image-gen-models-prompting-guide) 规范):

- **文生图**:场景 + 主体 + 细节 + 构图 + 约束(5 段式)
- **文生视频**:上述 + 镜头运动 + 时间线
- **图生图**:保留项 + 修改边界(编辑任务专用)
- **图生视频**:锚定帧 + 运动 + 相机
- **自动检测**:根据下游连线节点类型自动选模板

扩写结果的**输出语言**由「输出中文」勾选框控制(需先勾选「结构化扩写」):

- 不勾(默认)—— 扩写出**英文 prompt**,熟英语用户直接用英文扩写、生图
- 勾选 —— 扩写出**简体中文 prompt**,不熟英语用户在中文基础上扩写、生图

实现上只切换模板里的"输出语言"指令(单次 LLM 调用),结构化视觉描述方法论不变;扩写后的 prompt 直接写进 `text` 字段,传给下游节点。

### Prompt 组装:自动拼接 + @节点引用

**自动拼接** — 连到当前节点的上游文本节点,其内容会自动拼进 prompt(按节点 x 坐标从左到右排序),与 prompt 框里手输的内容合并生效,无需手动复制粘贴。

**@引用** — prompt 框输入 `@` → 弹出已连线的上游节点列表(图片节点带缩略图,文本节点带 ❝ 预览)→ 选中插入 `{@节点id}`。运行时:
- **图片节点** — 按引用顺序提取图片 URL,走 API 的 image 数组,prompt 里的 `{@xxx}` 替换成自然语言("the first reference image")
- **文本节点** — `{@xxx}` 替换成该节点的文本内容
- **安全限制** — 只能引用通过连线连到当前节点的上游节点;自动拼接段里的字面 `{@xxx}` 不会被误解析

### 画布交互

| 操作 | 方式 |
|------|------|
| **添加节点** | `/` 唤起 Command Palette,或拖连线到空白处弹出推荐 |
| **右键菜单** | 节点上:运行/复制/断开/删除;空白处:添加节点 |
| **撤销/重做** | `Ctrl+Z` / `Ctrl+Shift+Z`(zundo,上限 50 步;运行中禁用避免状态分叉) |
| **复制节点** | `Ctrl+D` 或 `Alt+拖拽` |
| **多选** | `Shift+点击` 或框选;移动端有专门的多选模式按钮 |
| **批量操作** | 底部浮动栏(运行/复制/删除) |
| **取消生成** | 运行中按钮变 CANCEL,点击真取消(abort fetch + pollVideo) |
| **快捷键速查** | `?` 弹出全部快捷键(移动端显示触屏手势) |

### 收藏与画廊

- **项目级画廊** — 画布页 header `◈ 画廊` 按钮(带作品数量徽标)打开侧滑面板,按项目隔离,自动收集本画布所有生成结果
- **★ 节点结果区直接收藏** — 生成结果旁的 ☆/★ 按钮一键收藏,乐观更新 + 失败回滚;画廊面板里的卡片同样可切换
- **全局画廊** — 首页顶栏 `★ Gallery` 入口,`/gallery` 独立路由跨项目聚合所有 ★ 内容,masonry 瀑布流,视频可点播放

### 移动端适配

桌面交互完整保留,触屏在**上面叠加**(不是替换式重写):

- **长按** — 节点 350ms / 空白 400ms 弹上下文菜单
- **手势** — 单指拖动平移画布、双指捏合缩放
- **底部工具条** — 撤销/重做圆形按钮(仅触屏显示)
- **多选模式** — 工具栏 ⊟ 按钮切换,点节点 toggle 选中
- **响应式** — handle 放大到 18px、MiniMap 隐藏、节点 280px、tab 栏横向滚动
- **触屏笔电识别** — `coarsePointer && !finePointer` 判断,Surface 等不算触屏

### 其他

- **批量生图** — 文生图/图生图节点可选 ×1/×2/×4 张并发生成,结果网格点选设为主图,全部自动进画廊
- **seed 复现** — 视频节点高级参数支持 seed + 负面提示词(相同 seed 复现同一结果)
- **视频断点恢复** — 刷新/重开页面后已有任务自动续接轮询,不重复创建(RPM 1/分钟下不浪费配额)
- **Run All 并行调度** — 分层拓扑,同层无依赖节点并发(图片上限 3),视频节点统一 65s 闸门限流并在节点上显示 ⏳ 倒计时
- **子图模板** — 框选节点 → 批量条 ◈ 存为模板 → `/` 命令面板"我的模板"一键插入(id 自动重映射)
- **分享链接** — Toolbar ⇗ 把工作流编码进 URL hash 复制,打开链接确认即导入(零后端)
- **存储管理** — 设置 → 存储:占用统计(图片/视频/上传/孤儿文件)、一键清理未收藏、画廊内单条删除
- **中文 prompt 自动翻译** — 非英文提示词自动翻成英文再调 API
- **本地永久缓存** — 生成结果下载到 `library/`,原 URL 过期也能访问
- **中英双语** — 设置面板一键切换,即时生效
- **暗/亮双主题** — 磷光工作室风格,持久化,首屏防闪烁
- **动态模型** — 设置面板拉取 Agnes 最新可用模型,支持自定义填入新模型名
- **无障碍** — 触控目标 ≥44px、aria 语义、`prefers-reduced-motion` 自动关停装饰动画

## 🚀 快速开始

### 1. 获取 API Key

前往 [platform.agnes-ai.com](https://platform.agnes-ai.com) → 注册 → API Keys → Create new secret key

> Agnes 目前全模态 API **无限期免费开放**,无需绑卡。

### 2. 配置环境变量

```bash
cp .env.example .env.local
# 编辑 .env.local,填入你的 API Key
```

### 3. 配置数据库（多用户版本必填）

```bash
# 本地 PostgreSQL 示例
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/phosphor"
# 或用 Neon / Supabase / RDS 等托管服务的连接串

# 首次启动前跑迁移
npm run db:migrate   # 开发环境
# 或
npm run db:push      # 生产环境直接推 schema
```

### 4. 生成密钥

```bash
# Auth.js 登录会话签名
echo AUTH_SECRET=$(openssl rand -base64 32)

# 用户 API Key 加密（AES-256-GCM）
echo ENCRYPTION_KEY=$(openssl rand -base64 32)
```

填入 `.env.local`。

### 5. 安装并启动

```bash
npm install
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)，进入 `/register` 注册账号。

> ⚠️ **首个管理员** 用 `.env` 里的 `ADMIN_EMAIL` 注册，自动获得 ADMIN 角色。注册后可访问 `/admin` 入口管理用户。
>
> 也可以在登录后到「设置 → API」里直接填 Key(优先于 .env)。

## 🔐 多用户部署

每个用户登录后:
- 在「设置 → API」填自己的 Agnes Key（独立计费，AES-256 加密后入库）
- 自己的项目 / 工作流 / 媒体都隔离在服务端 DB 里
- 管理员可在 `/admin` 管理所有用户

**权限模型：**
- `USER` — 普通使用者，只能访问自己的项目和媒体
- `ADMIN` — 超级管理员，可访问 `/admin` 后台、切换用户角色、禁用账号

**安全防护（服务端强制，所有项目/媒体按 userId 隔离）：**
- 所有 API Route 必须登录
- 媒体文件读取校验所有权（不能访问别人的缓存）
- API Key 仅入库密文，前端只拿 `hasApiKey` + `apiKeyHint`（脱敏显示）
- 密码 bcrypt(cost=12)哈希)

## 📖 使用方法

### 基本流程

1. **首页** → 新建项目(或从模板创建)
2. **画布** → 按 `/` 搜索添加节点,或从节点右侧 ● 拖到空白处弹出推荐
3. **连线** — 拖拽节点右侧 ● 到下一个节点左侧 ●
4. **运行** — 点节点底部 EXECUTE,自动先跑完上游
5. **画廊** — 画布 header 点 `◈ 画廊` 查看本项目作品;结果旁点 ☆ 收藏 → 首页 ★ Gallery 看全部收藏

### 文本节点扩写 + 输出语言

1. 加文本节点,写 prompt
2. 选「扩写目标」(auto / 文生图 / 文生视频 / 图生图 / 图生视频)
3. 勾选「结构化扩写」
4. 不熟英语?勾「输出中文」(依赖扩写)→ 扩写直接输出中文 prompt
5. 点 AUGMENT → 按目标类型的专业模板生成 prompt(语言取决于上一步)

### 多图融合

1. 加多个「文生图」或「上传图片」节点,生成/上传不同的图
2. 全部连到同一个「图生图」节点
3. 在图生图的 prompt 框输入 `@` → 选择上游节点 → 插入引用
4. 写编辑指令(如「把 {@文生图_a1b2} 的风格融合到 {@上传_c3d4} 的构图」)
5. 运行 → 模型同时参考所有引用的图

### 键盘快捷键

| 快捷键 | 功能 |
|--------|------|
| `/` | 添加节点(Command Palette) |
| `?` | 快捷键速查表(移动端显示手势) |
| `Ctrl/⌘ + Enter` | 运行选中节点 |
| `Ctrl/⌘ + D` | 复制选中节点 |
| `Ctrl/⌘ + Z` | 撤销(运行中禁用) |
| `Ctrl/⌘ + Shift + Z` | 重做(运行中禁用) |
| `Delete` | 删除选中 |
| `Shift + 点击` | 多选 |
| 右键 / 长按 | 上下文菜单 |

## 🏗️ 技术栈

| 层 | 技术 | 说明 |
|----|------|------|
| 框架 | Next.js 16 (App Router) | 全栈 TypeScript,viewport 独立导出 |
| 画布 | @xyflow/react 12 | 节点连线引擎 |
| 状态 | Zustand 5 + zundo | 全局状态 + 撤销/重做(50 步上限) |
| 数据库 | PostgreSQL + Prisma 7 | 项目/用户/媒体持久化,按 userId 隔离 |
| 鉴权 | Auth.js v5 (NextAuth) | 邮箱+密码 Credentials,jwt session |
| 加密 | AES-256-GCM | 用户 API Key 加密入库,不明文存储 |
| 样式 | Tailwind CSS 4 | 原子化 CSS,CSS 变量双主题 |
| i18n | 自建轻量方案 | 中英双语,零依赖 |
| 字体 | Fraunces + JetBrains Mono | 衬线 + 等宽,本地化 |
| API | Agnes AI | OpenAI 兼容协议 |
| 限流 | Upstash Redis(可选) | 注册接口分布式 Rate Limit,无配置时 fallback 内存 |
| 测试 | Vitest | 83 个单测(8 个测试文件) |

**零 Python 依赖,全 TypeScript。**

## 📁 项目结构

```
agnes-workbench/
├── app/
│   ├── (app)/                        # 需登录的应用路由组
│   │   ├── page.tsx                  #   首页 Dashboard
│   │   ├── canvas/[projectId]/       #   画布页
│   │   └── layout.tsx                #   应用布局(登录态检查)
│   ├── (auth)/                       # 认证路由组(未登录可访问)
│   │   ├── login/                    #   登录
│   │   └── register/                 #   注册
│   ├── (admin)/                      # 管理后台路由组(ADMIN only)
│   │   ├── admin/                    #   统计面板
│   │   ├── admin/users/              #   用户管理
│   │   └── admin/projects/           #   项目管理
│   ├── gallery/page.tsx              # ★ 全局画廊(跨项目收藏)
│   ├── layout.tsx                    # 根布局(viewport + 主题防闪烁)
│   ├── globals.css                   # 设计系统(双主题 + 移动端 + reduced-motion)
│   └── api/
│       ├── auth/                     # Auth.js 端点 + 注册
│       ├── agnes/                    # Agnes API 代理(text/image/video/models)
│       ├── cache/                    # 本地缓存代理(GET 文件 + PATCH 收藏)
│       ├── admin/                    # 管理后台 API(users/projects/stats)
│       ├── projects/                 # 项目 CRUD
│       ├── settings/                 # 用户设置(API Key 加密存储)
│       ├── gallery/                  # 全局画廊(★ 收藏列表)
│       ├── upload/                   # 图片上传
│       └── library/                  # 项目级归档列表
├── auth.ts                           # Auth.js v5 配置(Credentials + jwt)
├── proxy.ts                          # Next.js 16 proxy(登录检查 + CSRF 同源校验)
├── components/                       # UI 组件
├── lib/
│   ├── store.ts                      # Zustand 状态 + 执行引擎 + runAll token 限流
│   ├── agnes.ts                      # Agnes API 客户端(动态模型 + 中文翻译)
│   ├── cache.ts                      # 缓存管理(Prisma + SSRF/DNS 防护 + 重定向安全 + 流式下载)
│   ├── cache-logic.ts                # 缓存纯逻辑(过滤/排序,无 IO 依赖,便于单测)
│   ├── auth-guard.ts                 # requireUser/requireAdmin + isSameOrigin(CSRF)
│   ├── crypto.ts                     # AES-256-GCM 加解密
│   ├── user-key.ts                   # 用户 API Key 从 DB 解密取用
│   ├── prisma.ts                     # Prisma Client 单例
│   ├── rate-limit.ts                 # 分布式 Rate Limit(Redis 优先,内存 fallback)
│   ├── prompt-templates.ts           # 结构化扩写模板
│   ├── prompt-resolve.ts             # @引用解析(图片+文本) + prompt 自动拼接 + 目标检测
│   ├── settings.ts                   # 全局设置
│   ├── db.ts                         # IndexedDB(前端项目状态缓存)
│   ├── i18n.ts + dictionaries/       # 国际化(zh/en)
│   ├── workflow.ts                   # 拓扑排序 + 上游输出收集
│   ├── workflow-io.ts                # 导入导出
│   └── __tests__/                    # 单元测试(70 个,8 个测试文件)
├── prisma/
│   ├── schema.prisma                 # 数据模型(User/Project/MediaAsset)
│   └── migrations/                   # 迁移文件(团队共享 schema 演进)
└── public/                           # 静态资源(截图)
```

## ⚙️ 设置

点击界面齿轮图标:

| Tab | 选项 |
|-----|------|
| **API** | API Key(覆盖 .env)、Base URL、连接测试(分 ok/partial/fail 三档) |
| **模型** | 拉取 Agnes 最新模型列表、自定义文本/图片/视频模型名、开发者文档链接 |
| **生成参数** | 默认图片尺寸、视频帧数/帧率、自动翻译开关 |
| **外观** | 主题(暗/亮)、节点动画 |
| **语言** | 中文 / English |

## 🎨 设计系统

- **配色** — 深蓝黑底(`#0a0e14`) + 琥珀橙(`#f4a261`) + 磷光绿(`#7dd3a0`)
- **字体** — Fraunces(衬线) + JetBrains Mono(等宽)
- **节点符号** — 希腊字母(Τ/ℑ/Ϝ/Σ/Φ)
- **动效** — 连线流动、状态灯闪烁、扫描线、进度条发光
- **连线方向** — source handle 琥珀色圆形强发光,target handle 磷光绿圆角方形

## 🔒 安全

### 认证与隔离

- **Auth.js v5** — 邮箱+密码 Credentials Provider,jwt session(30 天)
- **API Key 加密** — AES-256-GCM 加密后入库,前端只拿脱敏显示(`hasApiKey` + mask)
- **数据隔离** — 所有项目/媒体按 userId 隔离,Prisma `@@unique([userId, hash])`
- **管理后台** — ADMIN 角色校验 + cuid 格式校验(IDOR 防护)
- **Rate Limit** — 注册接口分布式限流(Upstash Redis,无配置时 fallback 内存)

### 请求安全

- **CSRF 防护** — proxy.ts 对所有非 GET 请求校验 Origin === Host,排除 Auth.js 自带 token 的路由
- **SSRF 防护** — 域名白名单(只允许 Agnes 域名,可 env 扩充)
- **DNS rebinding 防护** — `assertSafeExternalUrl` = 白名单 + `dns.lookup` 预解析(agnes 路由 + cache 路径统一)
- **重定向 SSRF 防护** — `redirect: 'manual'` + 每跳重验 + 限 5 跳
- **路径遍历防护** — 所有本地路径校验不越出 `library/` 目录
- **文件大小上限** — 200MB(缓存)/ 20MB(上传)/ 10MB(base64 转换),流式校验防 OOM
- **下载超时** — 30s AbortController,防慢速攻击挂死 manifest 锁

### 画布安全

- **@节点引用安全** — 只允许引用通过连线连到当前节点的上游节点
- **undo/redo 安全** — 节点运行中禁用撤销/重做,避免状态分叉
- **并发安全** — runAll token 防重叠 + runNode 重入等旧 promise 退出 + cacheUrl projectId 快照防跨项目污染

## 🚢 部署

### 前置准备

1. **PostgreSQL** — 本地 Docker 或云端(Neon/Supabase/RDS)
2. **环境变量** — 复制 `.env.example` 为 `.env.local`,填入:
   - `DATABASE_URL` — PostgreSQL 连接串
   - `AUTH_SECRET` — `openssl rand -base64 32`
   - `ENCRYPTION_KEY` — `openssl rand -base64 32`(用户 API Key 加密用)
   - `ADMIN_EMAIL` — 首个管理员邮箱(注册时自动授权)
3. **数据库迁移** — `npx prisma migrate deploy`
4. **(可选) Upstash Redis** — 注册 [upstash.com](https://upstash.com) 创建 Redis,填入 `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`(不配则 rate limit 走内存,单实例开发够用)

### 本机

```bash
npm install
npx prisma migrate deploy   # 建表
npm run build && npm start
```

### Vercel

1. [vercel.com](https://vercel.com) → Import → 选 `techdou/agnes-workbench`
2. Environment Variables 添加 `DATABASE_URL` / `AUTH_SECRET` / `ENCRYPTION_KEY` / `ADMIN_EMAIL`
3. (可选)加 `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`
4. Deploy

> ⚠️ Vercel serverless 文件系统临时,`library/` 缓存不持久。自部署或挂载持久卷无此限制。

## 🔧 CI/CD

GitHub Actions:push/PR 自动跑 `npm ci` + `tsc --noEmit` + `npm run build`。

## 🌿 分支说明

| 分支 | 说明 |
|------|------|
| `main` | 单机版,IndexedDB 本地存储,无鉴权 |
| `feat/multi-user` | 多用户版,Prisma + PostgreSQL + Auth.js v5 鉴权,数据按用户隔离 |

multi-user 分支需要额外的环境变量(`DATABASE_URL` / `AUTH_SECRET` / `ENCRYPTION_KEY`),详见 `.env.example` 对应段落。

## ⚠️ 限制

- 视频免费 RPM ≈ 1 次/分钟,单次 30-60 秒
- `num_frames` 必须 8n+1(81/121/241/441)
- 视频宽高必须 8 的倍数
- 多图视频 ≥ 2 张图自动切 `keyframes` 模式

## 🧪 测试

```bash
npm test          # 跑全部 83 个单测
npm run lint      # ESLint(0 error)
npx tsc --noEmit  # 类型检查(0 error)
```

测试覆盖(8 个测试文件):
- `workflow.test.ts` — 拓扑排序、上游输出收集、环检测
- `topological-sort.test.ts` — 执行顺序拓扑排序、**分层拓扑(并行调度)**、**连线环检测**
- `prompt-resolve.test.ts` — @引用解析(图片/文本)、自动拼接、目标类型检测
- `store.test.ts` — 节点推荐列表
- `topological-sort.test.ts` — 环路检测抛错、菱形依赖、孤立节点
- `agnes.test.ts` — 视频/图片 URL 提取(extractVideoUrl / extractImageUrls 回归)
- `prompt-templates.test.ts` — 结构化扩写模板(各目标类型 + 中英文输出语言)
- `cache.test.ts` — 过滤排序纯函数(projectId/收藏/组合/老数据 fallback)
- `crypto.test.ts` — AES-256-GCM 加解密(轮换前缀/不同 IV/篡改检测)

## 📝 License

[Apache-2.0](LICENSE) © 2026 TechDou
