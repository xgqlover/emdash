// [XG-CUSTOM 2026-10-16] 历史欠账补标：本文件含 fork 定制（中文化/界面适配） —— 台账见 scripts/xg-custom/manifest.json
// The single plugin registry
import type { CLIAgentPluginProvider } from '@emdash/core/services/agent-plugins/api/plugins';
import { createPluginRegistry } from '@emdash/shared/plugins';
import { provider as amp } from './impl/amp';
import { provider as antigravity } from './impl/antigravity';
import { provider as auggie } from './impl/auggie';
import { provider as autohand } from './impl/autohand';
import { provider as bob } from './impl/bob';
import { provider as charm } from './impl/charm';
import { provider as claude } from './impl/claude';
import { provider as cline } from './impl/cline';
import { provider as codebuddy } from './impl/codebuddy';
import { provider as codebuff } from './impl/codebuff';
import { provider as codex } from './impl/codex';
import { provider as commandcode } from './impl/commandcode';
import { provider as continueCli } from './impl/continue';
import { provider as copilot } from './impl/copilot';
import { provider as cursor } from './impl/cursor';
import { provider as devin } from './impl/devin';
import { provider as deepseek } from './impl/deepseek';
import { provider as droid } from './impl/droid';
import { provider as freebuff } from './impl/freebuff';
import { provider as goose } from './impl/goose';
import { provider as grok } from './impl/grok';
import { provider as hermes } from './impl/hermes';
import { provider as jules } from './impl/jules';
import { provider as junie } from './impl/junie';
import { provider as kilocode } from './impl/kilocode';
import { provider as kimi } from './impl/kimi';
import { provider as kiro } from './impl/kiro';
import { provider as letta } from './impl/letta';
import { provider as mimocode } from './impl/mimocode';
import { provider as mistral } from './impl/mistral';
import { provider as muse } from './impl/muse';
import { provider as ohMyPi } from './impl/oh-my-pi';
import { provider as opencode } from './impl/opencode';
import { provider as pi } from './impl/pi';
import { provider as primeAgent } from './impl/prime-agent';
import { provider as qoder } from './impl/qoder';
import { provider as qwen } from './impl/qwen';
// [XG-CUSTOM 2026-10-16] 项我 10 个 bot provider 注册（scout 于 2026-11-10 补齐）（fork 定制；台账见 scripts/xg-custom/manifest.json）
import { provider as xiangwo } from './impl/xiangwo';
import { provider as xiangwo_sxsj } from './impl/xiangwo-sxsj';
import { provider as xiangwo_babado } from './impl/xiangwo-babado';
import { provider as xiangwo_scout } from './impl/xiangwo-scout';
import { provider as xiangwo_dayi } from './impl/xiangwo-dayi';
import { provider as xiangwo_shangcha } from './impl/xiangwo-shangcha';
import { provider as xiangwo_shuobo } from './impl/xiangwo-shuobo';
import { provider as xiangwo_yunyou } from './impl/xiangwo-yunyou';
import { provider as xiangwo_chief_engineer } from './impl/xiangwo-chief-engineer';
import { provider as xiangwo_ceo } from './impl/xiangwo-ceo';
import { provider as xiangwo_caiwuzongguan } from './impl/xiangwo-caiwuzongguan';
// [XG-CUSTOM 2026-12-04] pi 后端对照入口（同一 sxsj bot，xiangwo_acp.py --backend pi）
import { provider as pi_sxsj } from './impl/pi-sxsj';
// [XG-CUSTOM 2026-12-05] PD 原生入口（pilotdeck acp → PD AgentLoop + PD durable 子代理）
import { provider as pd_sxsj } from './impl/pd-sxsj';
// [XG-CUSTOM 2026-11-27] 共享维基 = 原生 ACP agent（知识中心只读接入）
// [XG 2026-11-27] 临时停用：kb（共享维基）ACP 插件注册后，1.2.171/172 的「创建对话」里
//   agent 列表变成空（No agent installed），170 装回即好 ⇒ 元凶就是这个注册。
//   共享维基的 MCP 已经通过 native/<bot>/mcp.json 的 stdio 条目接上，不依赖这个 ACP 插件。
// import { provider as kb } from './impl/kb';
import { provider as rovo } from './impl/rovo';
import { provider as zero } from './impl/zero';

export { asAgentProviderId } from './types';
export type { AgentProviderId } from './types';

export const pluginRegistry = createPluginRegistry<CLIAgentPluginProvider>();

for (const p of [
  codex,
  claude,
  grok,
  devin,
  // [XG-CUSTOM 2026-10-26] DeepSeek（dsh）作为「自带 CLI agent」接入 —— 官方卖点③的第一个样本
  deepseek,
    qwen,
// [XG-CUSTOM 2026-10-16] 项我 10 个 bot provider 注册（scout 于 2026-11-10 补齐）（fork 定制；台账见 scripts/xg-custom/manifest.json）
  xiangwo,
  xiangwo_sxsj,
  xiangwo_babado,
  xiangwo_scout,
  xiangwo_dayi,
  xiangwo_shangcha,
  xiangwo_shuobo,
  xiangwo_yunyou,
  xiangwo_chief_engineer,
  xiangwo_ceo,
  xiangwo_caiwuzongguan,
  // [XG-CUSTOM 2026-12-04] pi 后端对照入口（sxsj 的 pi 版）
  pi_sxsj,
  pd_sxsj,
  // [XG-CUSTOM 2026-11-27] 共享维基
  // kb, // 见上：临时停用
  droid,
  antigravity,
  cursor,
  copilot,
  amp,
  commandcode,
  opencode,
  hermes,
  charm,
  auggie,
  goose,
  kimi,
  kilocode,
  kiro,
  rovo,
  cline,
  codebuddy,
  continueCli,
  codebuff,
  freebuff,
  mistral,
  jules,
  junie,
  ohMyPi,
  pi,
  primeAgent,
  qoder,
  letta,
  autohand,
  mimocode,
  muse,
  zero,
  bob,
]) {
  pluginRegistry.register(p);
}
