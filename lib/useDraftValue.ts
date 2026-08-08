'use client';

// useDraftValue —— 受控输入框的本地草稿态
//
// [根因] React 的受控组件恢复机制(ChangeEventPlugin → restoreControlledState):
// 每次 input 事件分发完后,React 会把 DOM 的 value 强制回写为「上一次渲染时的 props 值」。
// 当 textarea 的 value 直接来自外部 store(zustand)时,store 触发的重渲染排在回灌之后,
// 于是 DOM 先被旧 props 覆盖、再被新 props 写一遍,产生三个连带 bug:
//   1. IME 组字期:组字文本不在 props 里(isComposing 跳过了 onChange)→ 回灌把组字文本抹掉
//      → 浏览器提前结束组字会话,拼音字母被当成正文提交("nv" 直接进文本)
//   2. Backspace/Delete:value 被写两次(旧值→新值),每次写入都把光标甩到文本末尾
//      → 光标跳走,后续删除落在错误位置
//   3. Ctrl+Z:程序化写 value 会清空浏览器原生撤销栈 → 文本框内撤销失效
//
// [解法] 标准受控输入模式:value 来自组件自己的 useState(与 input 事件同周期刷新,
// 回灌时 props 永远等于 DOM 当前值 → 回灌成 no-op,光标/组字/撤销栈全部不受干扰),
// store 只作为数据落点同步写入;外部值变化(扩写结果、全局撤销 redo 等)才回灌草稿。
import { useEffect, useRef, useState } from 'react';

export function useDraftValue(
  external: string,
  onExternalChange: (v: string) => void,
): [string, (v: string) => void] {
  const [draft, setDraft] = useState(external);
  // 最近一次由本组件发出的值;用于区分「自己输入的回声」与「外部真实变更」
  const lastSent = useRef(external);

  useEffect(() => {
    if (external !== lastSent.current) {
      lastSent.current = external;
      setDraft(external);
    }
  }, [external]);

  const change = (v: string) => {
    lastSent.current = v;
    setDraft(v);
    onExternalChange(v);
  };

  return [draft, change];
}
