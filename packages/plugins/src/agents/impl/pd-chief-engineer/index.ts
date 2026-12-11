// [XG-CUSTOM 2026-12-05] PD 原生入口：同一个 chief-engineer bot，走 `pilotdeck acp`（PD AgentLoop + PD durable 子代理）。
//   替代 `xiangwo_acp.py`（Python 的第二套 loop 只保留 dot 作为主循环属主）。
import { definePlugin, registerPluginBehavior } from '@emdash/core/services/agent-plugins/api/plugins';
import { passthroughMcpAdapter } from '@emdash/core/services/agent-plugins/api/plugins/helpers';
import { createNativeAcpBehavior } from '../../helpers/acp-stdio';
import { icon } from '../xiangwo/icon';
import { enrichXiangwoUpdate } from '../xiangwo/acp-transform';

export const plugin = definePlugin(
  {
    id: 'pd-chief-engineer',
    name: '总工',
    description: '总工 bot（唯一入口：PD 原生后端，AgentLoop + durable 子代理 + 技能/工具桥）',
    websiteUrl: '',
  },
  {
    prompt: { kind: 'none' },
    acp: { kind: 'supported' },
    // [XG-CUSTOM 2026-12-11] PD ACP 已实现 session/load + loadSession=true，改为 resumable；
    // session/new 会接收 mcpServers（PD 侧合并自己的 mcp.json）
    sessions: { kind: 'resumable' },
    // [XG-CUSTOM 2026-12-09] 与 PD 共用一份配置：~/.pilotdeck/mcp.json（PD 的 loadMcpServerConfig 也读它）
    mcp: { kind: 'supported', scope: 'global', supportedTransports: ['stdio', 'http'] },
    hostDependency: { id: 'pd-chief-engineer', binaryNames: ['node'] },
  },
  { icon }
);

export const provider = registerPluginBehavior(plugin, {
  // [XG-CUSTOM 2026-12-09] 列表 = PD 实际会加载的那份文件，不再声明 none
  mcp: passthroughMcpAdapter('.pilotdeck/mcp.json'),
  acp: {
    ...createNativeAcpBehavior(() => ({
      command: 'node',
      args: [
        '/persistent/home/xgqlover/天天项上/五层四维记忆系统/工具链/PiDurable-PD/pd/dist/src/cli/pilotdeck.js',
        'acp',
        '--bot',
        'chief-engineer',
      ],
      env: { XIANGWO_BOT: 'chief-engineer' },
    })),
    enrich: enrichXiangwoUpdate,
  },
});
