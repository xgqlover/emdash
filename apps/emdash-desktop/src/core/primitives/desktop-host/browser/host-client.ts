import type { ContractClient } from '@emdash/wire/rpc';
import { domainClient } from '@core/primitives/wire/browser/connection';
// [XG-CUSTOM 2026-10-16] fork 定制（中文化/界面适配）；台账见 scripts/xg-custom/manifest.json
import { desktopHostContract, desktopHostDomain, type KaneoActInput } from '../api/host-contract';

export type HostClient = ContractClient<typeof desktopHostContract>;

/** Typed client for the desktop host wire domain (shell, clipboard, dialogs, window). */
export function getHostClient(): Promise<HostClient> {
  return domainClient<HostClient>(desktopHostDomain, desktopHostContract);
}

export async function openExternal(url: string) {
  return (await getHostClient()).openExternal({ url });
}

export async function openXiangwoFloating() {
  return (await getHostClient()).openXiangwoFloating();
}

export async function openWeKnora() {
  return (await getHostClient()).openWeKnora();
}

// [XG-CUSTOM] OpenViking 窗口
export async function openOpenViking() {
  return (await getHostClient()).openOpenViking();
}

export async function openT8() {
  return (await getHostClient()).openT8();
}

// [XG-CUSTOM] Kaneo 窗口（项我流程枢纽，5180）
export async function openKaneo() {
  return (await getHostClient()).openKaneo();
}

// [XG-CUSTOM] AFFiNE 窗口（知识工作台，3010）
export async function openAffine() {
  return (await getHostClient()).openAffine();
}

// [XG-CUSTOM 2026-10-06] OpenDesign 窗口（设计工作台，7456）
export async function openOpenDesign() {
  return (await getHostClient()).openOpenDesign();
}


// [XG-CUSTOM 2026-10-09] WorkRally 本地出图参数面板窗口（8189/panel）
export async function openWorkRallyPanel() {
  return (await getHostClient()).openWorkRallyPanel();
}

// [XG-CUSTOM] 专家交接平台：列前专家主题 / 接下 / 删除
export async function expertHandoffByExpert(expert: string) {
  return (await getHostClient()).expertHandoffByExpert({ expert });
}

export async function expertHandoffAccept(id: string) {
  return (await getHostClient()).expertHandoffAccept({ id });
}

export async function expertHandoffDelete(id: string) {
  return (await getHostClient()).expertHandoffDelete({ id });
}

// [XG-CUSTOM] 新建交接
export async function expertHandoffAdd(bot: string, expert: string, title: string, summary: string, session: string, context: string) {
  return (await getHostClient()).expertHandoffAdd({ bot, expert, title, summary, session, context });
}

export async function expertHandoffList(bot: string, session: string) {
  return (await getHostClient()).expertHandoffList({ bot, session });
}

// [XG-CUSTOM 2026-11-11] 派给该 bot 的常驻 ticket worker；幂等
export async function expertHandoffDispatch(id: string) {
  return (await getHostClient()).expertHandoffDispatch({ id });
}

// [XG 2026-11-26] 交接台「任务」分区：本机所有 task
export async function tasksListAll() {
  return (await getHostClient()).tasksListAll({});
}

// [XG-CUSTOM] Pi 树专家名册（专家总览视图）
export async function expertRoster() {
  return (await getHostClient()).expertRoster({});
}

// [XG 2026-11-26] PD 活跃（哪些 task 的 PD session 正在跑）
export async function pdActiveList() {
  return (await getHostClient()).pdActiveList({});
}

// [XG 2026-11-26] task 占用/改动
export async function taskAdmin(input: {
  action: 'lease-list' | 'lease-acquire' | 'lease-release' | 'checkpoints';
  taskId?: string;
  holder?: string;
  force?: boolean;
}) {
  return (await getHostClient()).taskAdmin(input);
}

// [XG-CUSTOM 2026-10-08] Kaneo 看板（「自动化」视图的 Kaneo 面板）
export async function kaneoBoard(brief = false) {
  return (await getHostClient()).kaneoBoard({ brief });
}

// [XG-CUSTOM 2026-10-09] Kaneo 看板的**动作面**（建卡 / 一键开工）。
// 🔴 返回值**不保证是对象**：桥接的 `parseStdout` 解析失败时会把 stdout 原文当**字符串**返回
//    （`xiangwo-script-runner.ts::parseStdout` 的 catch 分支）。
//    ⇒ 面板侧必须显式判 `typeof result === 'object' && result !== null` 才算拿到结构化结果，
//      **别直接读 `.ok`** —— 那会得到 `undefined`，正好落进本项目的「空 ≠ 失败」坑。
export async function kaneoAct(payload: KaneoActInput) {
  return (await getHostClient()).kaneoAct(payload);
}

// [XG-CUSTOM] 浏览器工作台（task-spaces）：页面控制权交接，与专家交接台分开的一组
// ⚠️ 这是**另一条**通路：走 Wire（host 域）→ 主机感知的 runXiangwoScript（本机 spawn / 远程 SSH），
//    与 XiangwoFloatingPanel 用的那组 IPC（xiangwo:task-space-*）数据源相同、入口不同。
export async function taskSpaceList() {
  return (await getHostClient()).taskSpaceList({});
}

export async function taskSpaceHandoff(id: string) {
  return (await getHostClient()).taskSpaceHandoff({ id });
}

export async function taskSpaceTakeover(id: string) {
  return (await getHostClient()).taskSpaceTakeover({ id });
}

export async function taskSpaceComplete(id: string, keep: boolean) {
  return (await getHostClient()).taskSpaceComplete({ id, keep });
}

export async function copyTextToClipboard(text: string) {
  return (await getHostClient()).clipboardWriteText({ text });
}
