// [XG-CUSTOM 2026-12-04] pi 后端对照入口：同一个 bot（sxsj），走 xiangwo_acp.py --backend pi
//   目的：让 UI 下拉里能同时选“尚享设计（python）”和“尚享设计 · pi”，逐轮对比，不影响旧链路。
//   台账：scripts/xg-custom/manifest.json
import { definePlugin, registerPluginBehavior } from '@emdash/core/services/agent-plugins/api/plugins';
import { passthroughMcpAdapter } from '@emdash/core/services/agent-plugins/api/plugins/helpers';
import { createNativeAcpBehavior } from '../../helpers/acp-stdio';
import { icon } from '../xiangwo/icon';
import { enrichXiangwoUpdate } from '../xiangwo/acp-transform';

export const plugin = definePlugin(
  {
    id: 'pi-sxsj',
    name: '尚享设计 · pi',
    description: '尚享设计 bot 的 pi 后端（同一 persona/记忆/工作夹，ACP -> pi CLI），与 python 后端对照',
    websiteUrl: '',
  },
  {
    prompt: { kind: 'none' },
    acp: { kind: 'supported' },
    sessions: { kind: 'resumable' },
    mcp: { kind: 'supported', scope: 'global', supportedTransports: ['stdio', 'http'] },
    hostDependency: { id: 'pi-sxsj', binaryNames: ['python3', 'cmd'] },
  },
  { icon }
);

export const provider = registerPluginBehavior(plugin, {
  mcp: passthroughMcpAdapter('.xiangwo/native/sxsj/mcp.json'),
  acp: {
    ...createNativeAcpBehavior(() => ({
      command: 'python3',
      args: [
        '/persistent/home/xgqlover/天天项上/五层四维记忆系统/xiangwo_acp.py',
        '--backend',
        'pi',
      ],
      env: { XIANGWO_BOT: 'sxsj' },
    })),
    enrich: enrichXiangwoUpdate,
  },
});
