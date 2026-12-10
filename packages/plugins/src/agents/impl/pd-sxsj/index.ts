// [XG-CUSTOM 2026-12-05] PD 原生入口：同一个 sxsj bot，走 `pilotdeck acp`（PD AgentLoop + PD durable 子代理）。
//   替代 `xiangwo_acp.py --backend durable`（Python 的第二套 durable 已冻结）。
//   会话/工具/权限/持久化全在 PD；emdash 只是 ACP 客户端。
import { definePlugin, registerPluginBehavior } from '@emdash/core/services/agent-plugins/api/plugins';
import { passthroughMcpAdapter } from '@emdash/core/services/agent-plugins/api/plugins/helpers';
import { createNativeAcpBehavior } from '../../helpers/acp-stdio';
import { icon } from '../xiangwo/icon';
import { enrichXiangwoUpdate } from '../xiangwo/acp-transform';

export const plugin = definePlugin(
  {
    id: 'pd-sxsj',
    name: '尚享设计',
    description: '尚享设计 bot（唯一入口：PD 原生后端，AgentLoop + durable 子代理 + 技能/工具桥）',
    websiteUrl: '',
  },
  {
    prompt: { kind: 'none' },
    acp: { kind: 'supported' },
    // [XG-CUSTOM 2026-12-05] 声明必须与 PD ACP 实现一致，别再说得好听：
    //   · PD initialize 回 loadSession:false，session/load 未实现 → 不可能续接，
    //     所以是 stateless（这个字段只影响设置页 "Supports: …" 文案，运行时看 loadSession）；
    //   · PD 的 session/new 丢弃 params.mcpServers → emdash 侧 passthrough 的 MCP 不会生效，
    //     不再声明 mcp supported（PD 自己管工具/MCP）。
    sessions: { kind: 'stateless' },
    // [XG-CUSTOM 2026-12-09] 与 PD 共用一份配置：~/.pilotdeck/mcp.json（PD 的 loadMcpServerConfig 也读它）
    mcp: { kind: 'supported', scope: 'global', supportedTransports: ['stdio', 'http'] },
    hostDependency: { id: 'pd-sxsj', binaryNames: ['node'] },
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
        'sxsj',
      ],
      env: { XIANGWO_BOT: 'sxsj' },
    })),
    enrich: enrichXiangwoUpdate,
  },
});
