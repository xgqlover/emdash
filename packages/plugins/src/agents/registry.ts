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
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-babado：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_babado } from './impl/pd-babado';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-scout：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_scout } from './impl/pd-scout';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-dayi：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_dayi } from './impl/pd-dayi';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-shangcha：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_shangcha } from './impl/pd-shangcha';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-shuobo：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_shuobo } from './impl/pd-shuobo';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-yunyou：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_yunyou } from './impl/pd-yunyou';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-chief-engineer：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_chief_engineer } from './impl/pd-chief-engineer';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-ceo：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_ceo } from './impl/pd-ceo';
// [XG-CUSTOM 2026-12-05] 摘除 python 入口 xiangwo-caiwuzongguan：一个 bot 一个入口（PD 原生后端起）
import { provider as pd_caiwuzongguan } from './impl/pd-caiwuzongguan';
// [XG-CUSTOM 2026-12-05] 旧 python 入口 = 只读历史入口（legacy）：
//   c 版把这些 id 摘掉后，37 条 xiangwo-sxsj / 19 条 xiangwo-babado 等旧会话全部
//   「Provider 'xiangwo-sxsj' does not support ACP」打不开。现在重新注册，
//   但用 LEGACY_AGENT_IDS 把它们从「新建对话/设置」的 agent 列表里过滤掉。
import { provider as l_xiangwo_sxsj } from './impl/xiangwo-sxsj';
import { provider as l_xiangwo_babado } from './impl/xiangwo-babado';
import { provider as l_xiangwo_scout } from './impl/xiangwo-scout';
import { provider as l_xiangwo_dayi } from './impl/xiangwo-dayi';
import { provider as l_xiangwo_shangcha } from './impl/xiangwo-shangcha';
import { provider as l_xiangwo_shuobo } from './impl/xiangwo-shuobo';
import { provider as l_xiangwo_yunyou } from './impl/xiangwo-yunyou';
import { provider as l_xiangwo_ceo } from './impl/xiangwo-ceo';
import { provider as l_xiangwo_chief_engineer } from './impl/xiangwo-chief-engineer';
import { provider as l_xiangwo_caiwuzongguan } from './impl/xiangwo-caiwuzongguan';
// [XG-CUSTOM 2026-12-05] 摘除 pi 对照入口 pi-sxsj：同上（要做后端对照用临时分支/临时版本）
// [XG-CUSTOM 2026-12-05] sxsj 唯一入口：PD 原生（pilotdeck acp → PD AgentLoop + PD durable 子代理）
//   口径：一个 bot 一个入口；python/pi 两个对照入口已摘（文件保留，不注册）。
import { provider as pd_sxsj } from './impl/pd-sxsj';
// [XG-CUSTOM 2026-11-27] 共享维基 = 原生 ACP agent（知识中心只读接入）
// [XG 2026-11-27] 临时停用：kb（共享维基）ACP 插件注册后，1.2.171/172 的「创建对话」里
//   agent 列表变成空（No agent installed），170 装回即好 ⇒ 元凶就是这个注册。
//   共享维基的 MCP 已经通过 native/<bot>/mcp.json 的 stdio 条目接上，不依赖这个 ACP 插件。
// import { provider as kb } from './impl/kb';
import { provider as rovo } from './impl/rovo';
import { provider as zero } from './impl/zero';

// [XG-CUSTOM 2026-12-05] legacy provider id：只在「打开旧会话」时解析，不出现在新建列表。
export const LEGACY_AGENT_IDS: ReadonlySet<string> = new Set([
  'xiangwo-sxsj',
  'xiangwo-babado',
  'xiangwo-scout',
  'xiangwo-dayi',
  'xiangwo-shangcha',
  'xiangwo-shuobo',
  'xiangwo-yunyou',
  'xiangwo-ceo',
  'xiangwo-chief-engineer',
  'xiangwo-caiwuzongguan',
]);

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
  // legacy（只读历史；列表里过滤，见 LEGACY_AGENT_IDS）
  l_xiangwo_sxsj,
  l_xiangwo_babado,
  l_xiangwo_scout,
  l_xiangwo_dayi,
  l_xiangwo_shangcha,
  l_xiangwo_shuobo,
  l_xiangwo_yunyou,
  l_xiangwo_ceo,
  l_xiangwo_chief_engineer,
  l_xiangwo_caiwuzongguan,
  pd_babado,
  pd_scout,
  pd_dayi,
  pd_shangcha,
  pd_shuobo,
  pd_yunyou,
  pd_chief_engineer,
  pd_ceo,
  pd_caiwuzongguan,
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
