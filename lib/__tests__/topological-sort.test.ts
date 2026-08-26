import { describe, it, expect, beforeAll } from 'vitest';
import type { Node, Edge } from '@xyflow/react';
import { CYCLE_ERROR, topologicalLayers as layersFn } from '../workflow';

// topologicalSort 是 store.ts 的内部函数,导出供纯函数测试
// 环错误用稳定 code 抛出(CYCLE_ERROR),由 store 层翻译成 i18n 文案
describe('topologicalSort', () => {
  let topologicalSort: (nodes: Node[], edges: Edge[]) => Node[];

  beforeAll(async () => {
    const mod = await import('../store');
    topologicalSort = mod.topologicalSort;
  });

  function makeNode(id: string, type = 'text'): Node {
    return { id, type, position: { x: 0, y: 0 }, data: {} };
  }
  function makeEdge(source: string, target: string): Edge {
    return { id: `${source}-${target}`, source, target };
  }

  it('线性链路按拓扑顺序排列(A→B→C)', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c')];
    const edges = [makeEdge('a', 'b'), makeEdge('b', 'c')];
    const sorted = topologicalSort(nodes, edges).map((n) => n.id);
    expect(sorted).toEqual(['a', 'b', 'c']);
  });

  it('孤立节点(无连线)保留在结果中', () => {
    const nodes = [makeNode('a'), makeNode('lonely')];
    const edges: Edge[] = [];
    const sorted = topologicalSort(nodes, edges).map((n) => n.id);
    expect(sorted).toContain('a');
    expect(sorted).toContain('lonely');
  });

  // [CRITICAL 回归] 环路必须抛错,不能静默吞掉当成孤立节点执行
  it('环路(A→B→C→A)抛错,不静默执行', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c')];
    const edges = [makeEdge('a', 'b'), makeEdge('b', 'c'), makeEdge('c', 'a')];
    expect(() => topologicalSort(nodes, edges)).toThrow(CYCLE_ERROR);
  });

  it('自环(A→A)抛错', () => {
    const nodes = [makeNode('a')];
    const edges = [makeEdge('a', 'a')];
    expect(() => topologicalSort(nodes, edges)).toThrow(CYCLE_ERROR);
  });

  it('部分环 + 部分正常节点,有环就抛错', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c'), makeNode('d')];
    // a→b 正常;d 自环
    const edges = [makeEdge('a', 'b'), makeEdge('d', 'd')];
    expect(() => topologicalSort(nodes, edges)).toThrow(CYCLE_ERROR);
  });

  it('菱形依赖(DAG)正确排序', () => {
    // a→b, a→c, b→d, c→d
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c'), makeNode('d')];
    const edges = [makeEdge('a', 'b'), makeEdge('a', 'c'), makeEdge('b', 'd'), makeEdge('c', 'd')];
    const sorted = topologicalSort(nodes, edges).map((n) => n.id);
    expect(sorted.indexOf('a')).toBeLessThan(sorted.indexOf('b'));
    expect(sorted.indexOf('a')).toBeLessThan(sorted.indexOf('c'));
    expect(sorted.indexOf('b')).toBeLessThan(sorted.indexOf('d'));
    expect(sorted.indexOf('c')).toBeLessThan(sorted.indexOf('d'));
  });
});

// wouldCreateCycle:连线时的环检测(新增 source→target 边是否会成环)
describe('wouldCreateCycle', () => {
  let wouldCreateCycle: (edges: Edge[], source: string, target: string) => boolean;

  beforeAll(async () => {
    const mod = await import('../workflow');
    wouldCreateCycle = mod.wouldCreateCycle;
  });

  function makeEdge(source: string, target: string): Edge {
    return { id: `${source}-${target}`, source, target };
  }

  it('空边集:任意新边不成环', () => {
    expect(wouldCreateCycle([], 'a', 'b')).toBe(false);
  });

  it('自环(source === target)直接判环', () => {
    expect(wouldCreateCycle([], 'a', 'a')).toBe(true);
  });

  it('顺流方向连边(A→B 已有,连 A→C)不成环', () => {
    const edges = [makeEdge('a', 'b')];
    expect(wouldCreateCycle(edges, 'a', 'c')).toBe(false);
  });

  it('反向连边成环(A→B 已有,连 B→A)', () => {
    const edges = [makeEdge('a', 'b')];
    expect(wouldCreateCycle(edges, 'b', 'a')).toBe(true);
  });

  it('间接环(A→B→C 已有,连 C→A)', () => {
    const edges = [makeEdge('a', 'b'), makeEdge('b', 'c')];
    expect(wouldCreateCycle(edges, 'c', 'a')).toBe(true);
  });

  it('同类型互连不误判(A→B、C→B 已有,连 A→C 不成环)', () => {
    const edges = [makeEdge('a', 'b'), makeEdge('c', 'b')];
    expect(wouldCreateCycle(edges, 'a', 'c')).toBe(false);
  });
});

// topologicalLayers:分层拓扑(给 runAll 并行调度用)
describe('topologicalLayers', () => {
  function makeNode(id: string): Node {
    return { id, type: 'text', position: { x: 0, y: 0 }, data: {} };
  }
  function makeEdge(source: string, target: string): Edge {
    return { id: `${source}-${target}`, source, target };
  }

  beforeAll(async () => {
    // layersFn 已在顶部 import(纯函数,直接用)
  });

  it('菱形依赖分 3 层:a | b c | d', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c'), makeNode('d')];
    const edges = [makeEdge('a', 'b'), makeEdge('a', 'c'), makeEdge('b', 'd'), makeEdge('c', 'd')];
    const layers = layersFn(nodes, edges).map((l) => l.map((n) => n.id).sort());
    expect(layers).toEqual([['a'], ['b', 'c'], ['d']]);
  });

  it('同层互不依赖(可并发),层间保持先后', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c')];
    const edges = [makeEdge('a', 'c'), makeEdge('b', 'c')];
    const layers = layersFn(nodes, edges).map((l) => l.map((n) => n.id).sort());
    expect(layers).toEqual([['a', 'b'], ['c']]);
  });

  it('孤立节点(入度0)与首层同批并发', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('lonely')];
    const edges = [makeEdge('a', 'b')];
    const layers = layersFn(nodes, edges).map((l) => l.map((n) => n.id).sort());
    // 孤立节点入度为 0,自然落入第 0 层(与 a 并行),无需等全图跑完
    expect(layers).toEqual([['a', 'lonely'], ['b']]);
  });

  it('环路抛 CYCLE_ERROR', () => {
    const nodes = [makeNode('a'), makeNode('b'), makeNode('c')];
    const edges = [makeEdge('a', 'b'), makeEdge('b', 'c'), makeEdge('c', 'a')];
    expect(() => layersFn(nodes, edges)).toThrow(CYCLE_ERROR);
  });

  it('悬空边(指向不存在节点)不崩', () => {
    const nodes = [makeNode('a')];
    const edges = [makeEdge('a', 'ghost'), makeEdge('ghost2', 'a')];
    const layers = layersFn(nodes, edges).map((l) => l.map((n) => n.id));
    expect(layers.flat()).toEqual(['a']);
  });
});
