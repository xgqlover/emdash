// [XG-CUSTOM 2026-11-27] 共享维基（知识中心）作为 **原生 ACP agent** 接进 emdash。
//   用户口径：「我要的是共享中心接 ACP 给 emdash 用，不是 dsh」。
//   共享维基侧实现：`shared-wiki/src/shared_wiki/acp_agent.py`（stdio ACP；prompt → :8096 检索 → 回答）
//   本文件只做「注册 + 起进程」，不碰协议。
import {
  definePlugin,
  registerPluginBehavior,
} from '@emdash/core/services/agent-plugins/api/plugins';
import { passthroughMcpAdapter } from '@emdash/core/services/agent-plugins/api/plugins/helpers';
import { createNativeAcpBehavior } from '../../helpers/acp-stdio';
import { icon } from './icon';

const REPO = '/home/xgqlover/天天项上/五层四维记忆系统';

export const plugin = definePlugin(
  {
    id: 'kb',
    name: '共享维基',
    description: '共享维基（只读知识中心）：九层记忆 + 统一读门 :8096，ACP 原生接入',
    websiteUrl: '',
  },
  {
    prompt: { kind: 'none' },
    acp: { kind: 'supported' },
    sessions: { kind: 'resumable' },
    // [XG-CUSTOM 2026-11-27] 光声明 `mcp.supported` 只会在 MCP 页留个空壳；
    //   用户要求「emdash mcp 里也看到共享维基」⇒ 走 passthrough adapter，读这个文件里的 mcpServers。
    mcp: passthroughMcpAdapter('.xg-kb/mcp.json'),
    hostDependency: { id: 'kb', binaryNames: ['python3'] },
  },
  { icon }
);

export const provider = registerPluginBehavior(plugin, {
  acp: createNativeAcpBehavior(() => ({
    command: 'python3',
    args: ['-m', 'shared_wiki.acp_agent', '--stdio'],
    env: { PYTHONPATH: `${REPO}/shared-wiki/src` },
  })),
});
