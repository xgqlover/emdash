/**
 * [XG-CUSTOM 2026-12-10] 行高自校正的浏览器契约测试。
 *
 * 背景（真机截图）：助手正文的根节点把 height 钉在 measure 值上；一旦 measure 比
 * 真实内容少一行（表格换行/字体/图片），这一行还是按真实内容画出来，但下一行从
 * “偏小的保留高度”起算 ⇒ 后一条消息压在前一条上。
 *
 * 这里用 monkey-patch 把某条消息的 measure 人为减掉 80px 复现该形态：UnitRow 静止后
 * 必须用真实 scrollHeight 回写虚拟列表，让下一条消息从内容真正的底部之后开始。
 */

import { UNIT_REGISTRY } from '@components/engine/unit-registry';
import { DEFAULT_THEME } from '@core/theme';
import { afterEach, describe, expect, it } from 'vitest';
import { createChatContext } from '@/chat-context';
import { createChatView } from '@/chat-view';
import type { ChatMessage, TranscriptTurn } from '@/model';
import { createChatState } from '@/state/chat-state';

const nextPaint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const hosts: HTMLElement[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

function msg(id: string, role: ChatMessage['role'], text: string): ChatMessage {
  return { kind: 'message', id, seq: role === 'user' ? 0 : 1, role, text };
}

function turn(id: string, seq: number, item: ChatMessage): TranscriptTurn {
  return {
    id,
    seq,
    initiator: item.role === 'user' ? 'user' : 'agent',
    items: [item] as unknown as TranscriptTurn['items'],
    outcome: { kind: 'done' },
  };
}

async function mount(turns: TranscriptTurn[]): Promise<HTMLElement> {
  const ctx = createChatContext({ theme: DEFAULT_THEME });
  const state = createChatState(ctx);
  state.transcript.history.seed(turns);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:800px;height:600px;';
  document.body.appendChild(host);
  hosts.push(host);
  createChatView({ context: ctx, state, parent: host });
  await nextPaint();
  await nextPaint();
  await nextPaint();
  return host;
}

function rows(host: HTMLElement): HTMLElement[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[data-unit-id]')).sort(
    (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top
  );
}

describe('row height self-correction', () => {
  it('pulls the next row below the real content when measure under-reports', async () => {
    const def = UNIT_REGISTRY.message as unknown as {
      measure: (data: ChatMessage, ctx: unknown, vars: unknown) => number;
    };
    const original = def.measure;
    def.measure = (data, ctx, vars) => {
      const h = original(data, ctx, vars);
      return data.id === 'under-measured' ? Math.max(40, h - 80) : h;
    };
    try {
      const host = await mount([
        turn('t1', 0, msg('under-measured', 'assistant', '甲乙丙丁 '.repeat(220))),
        turn('t2', 1, msg('after', 'assistant', '后面这条不能被压住')),
      ]);
      const [first, second] = rows(host);
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      const firstTop = first.getBoundingClientRect().top;
      const secondTop = second.getBoundingClientRect().top;
      // 内容真实高度（含溢出）= scrollHeight；下一行必须从它之后开始。
      expect(secondTop - firstTop).toBeGreaterThanOrEqual(first.scrollHeight - 1);
    } finally {
      def.measure = original;
    }
  });
});
