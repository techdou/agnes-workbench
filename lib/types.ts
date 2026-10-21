// 节点类型定义

export type NodeStatus = 'idle' | 'running' | 'done' | 'error';

export type NodeType =
  | 'text'
  | 'imageInput'
  | 'textToImage'
  | 'imageToImage'
  | 'textToVideo'
  | 'imageToVideo'
  | 'multiImageVideo'
  | 'keyframe'
  | 'imagePreview'
  | 'videoPreview';

// 节点 data 结构(传给 React Flow node.data)
export interface BaseNodeData {
  status: NodeStatus;
  error?: string;
  [key: string]: unknown;
}

// 文本节点的扩写目标类型(auto = 自动检测下游节点类型)
export type PromptTarget = 'auto' | 'textToImage' | 'textToVideo' | 'imageToImage' | 'imageToVideo';

export interface TextNodeData extends BaseNodeData {
  text: string;
  // 可选:是否用 LLM 结构化扩写 prompt
  enhance?: boolean;
  // 扩写目标类型:决定使用哪种 prompt 模板(场景/主体/细节/构图/约束)
  targetType?: PromptTarget;
  // 可选:扩写输出语言。不勾=英文(默认),勾=中文
  // 用户可选:不熟英语→勾中文,直接用中文扩写和生图;熟英语→不勾,英文扩写
  outputChinese?: boolean;
}

// [F1] 批量生图的单张结果:原始 URL + 本地缓存 URL(缓存失败时 cached 缺失)
export interface ImageGalleryItem {
  url: string;
  cached?: string;
}

export interface TextToImageData extends BaseNodeData {
  prompt: string;
  size: string; // 如 1024x768
  count?: number; // [F1] 一次生成的张数(1/2/4),默认 1
  resultUrl?: string; // 生成结果图 URL(主图)
  cachedUrl?: string; // 本地缓存同源 URL(主图)
  gallery?: ImageGalleryItem[]; // [F1] 本批全部结果(点选切换主图)
}

export interface ImageToImageData extends BaseNodeData {
  prompt: string;
  size: string;
  count?: number;
  resultUrl?: string;
  cachedUrl?: string;
  gallery?: ImageGalleryItem[];
}

// [L1] 四个视频类节点(textToVideo/imageToVideo/multiImageVideo/keyframe)
// data 字段完全相同,合并为一个 interface
export interface VideoNodeData extends BaseNodeData {
  prompt: string;
  // [2026-10-22] 2.5 schema 参数(seconds "4"-"12" 字符串 + aspect_ratio 六档)
  seconds: string;
  aspectRatio: string;
  // v2.0 旧字段(存量项目文件里存在,读取容错;新建节点不再写入)
  width?: number;
  height?: number;
  numFrames?: number;
  frameRate?: number;
  negativePrompt?: string;
  // [F4] 复现支持:相同 seed + 相同 prompt 可复现同一结果(留空随机)
  seed?: number;
  resultUrl?: string;
  cachedUrl?: string;
  progress?: number;
  videoId?: string;
  slotWaitSec?: number; // [F8] RPM 队列等待倒计时秒数(运行中瞬态,不参与序列化语义)
}

// 向后兼容的别名(外部 import 可能用旧名)
export type TextToVideoData = VideoNodeData;
export type ImageToVideoData = VideoNodeData;
export type MultiImageVideoData = VideoNodeData;
export type KeyframeData = VideoNodeData;

export interface ImagePreviewData extends BaseNodeData {
  imageUrl?: string; // 来自上游或直接填
  cachedUrl?: string; // 本地缓存后的同源 URL
}

// 上传图片节点:用户上传的本地图片
export interface ImageInputData extends BaseNodeData {
  imageUrl?: string;  // 上传后的同源 URL(/api/cache/[hash])
  cachedUrl?: string; // 同 imageUrl(保持和其他节点字段一致)
}

export interface VideoPreviewData extends BaseNodeData {
  videoUrl?: string;
  cachedUrl?: string;
}

// 工作流执行时,节点输出的数据类型
export type NodeOutput =
  | { kind: 'text'; text: string }
  | { kind: 'image'; url: string }
  | { kind: 'video'; url: string }
  | { kind: 'images'; urls: string[] };
