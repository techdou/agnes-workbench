import { describe, it, expect, beforeAll } from 'vitest';

// 回归测试:zundo 撤销/重做历史跟踪
// [2026-08-08 修复] 历史曾被两类污染源中和:
//   1. partialize 无条件 .map 破坏引用判等 → saveStatus 等无关 set 全量入栈
//   2. undo 内 scheduleAutoSave 的 saveStatus 入栈,下一次 undo 弹掉该冗余条目 → 永远原地踏步
// 修复后:saveStatus 变更不得产生历史条目;运行期(pause)不产生历史条目
describe('temporal undo/redo', () => {
  let useFlowStore: (typeof import('../store'))['useFlowStore'];

  beforeAll(async () => {
    const mod = await import('../store');
    useFlowStore = mod.useFlowStore;
  });

  it('saveStatus 变更不入 undo 历史', () => {
    const s = () => useFlowStore.getState();
    const past = () => useFlowStore.temporal.getState().pastStates.length;

    s().clearAll();
    expect(past()).toBe(0);

    s().addNode('text');
    expect(past()).toBe(1);

    // saveStatus-only 变更:nodes/edges 引用未变 → 不入栈
    s().setSaveStatus('saving');
    s().setSaveStatus('saved');
    expect(past()).toBe(1);

    // 真实节点变更:入栈
    const nodeId = s().nodes[0].id;
    s().updateNodeData(nodeId, { text: 'h' });
    expect(past()).toBe(2);
  });

  it('undo/redo 逐步回退与前进', () => {
    const s = () => useFlowStore.getState();
    s().clearAll();

    s().addNode('text');
    const nodeId = s().nodes[0].id;
    s().updateNodeData(nodeId, { text: 'h' });
    s().updateNodeData(nodeId, { text: 'he' });

    s().undo();
    expect(s().nodes[0].data.text).toBe('h');
    s().undo();
    expect(s().nodes[0].data.text).toBeUndefined();

    s().redo();
    expect(s().nodes[0].data.text).toBe('h');
    s().redo();
    expect(s().nodes[0].data.text).toBe('he');
  });
});
