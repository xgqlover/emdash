import type { AgentProviderId } from '@emdash/plugins/agents/types';
import { useMemo } from 'react';
import { hostRefFromConnectionId } from '@core/features/agents/api/browser/client';
import { useAgentInstallationStatuses } from '@core/features/agents/api/browser/use-agent-installation-statuses';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import {
  buildAgentGroups,
  getAssumedInstalledAgents,
  type AgentDisableReason,
} from './agent-selector-options';

export function useAgentAvailability({
  connectionId,
  getDisabledReason,
  value,
}: {
  connectionId?: string;
  getDisabledReason?: AgentDisableReason;
  value: AgentProviderId | null;
}) {
  const host = hostRefFromConnectionId(connectionId);
  const { data: agents } = useAgents(host);
  const { data: statuses, install, isInstalling } = useAgentInstallationStatuses(host);

  // [XG-CUSTOM] 远程 host（SSH 项目）：hostDependency 检测不支持远程
  // （getDependencyManager 对 connectionId 直接返回 remoteRuntimeUnavailable），
  // 导致 listAgentInstallationStatus 整体失败 → 所有 agent 被归为 Not installed → 灰。
  // 只对 xiangwo 的 bot（远程 agent，依赖在远程 Linux 上，客户端本就无需检测）跳过检测
  // 视为可用；官方 agent 保持原样（依赖本地 hostDependency 检测，远程检测不到自然灰）。
  const isRemote = Boolean(connectionId);

  const dependencyData = useMemo(() => {
    if (!statuses) return null;
    const result: Record<string, { status: string; category: string }> = {};
    for (const s of statuses) {
      result[s.id] = { status: s.status, category: 'agent' };
    }
    return result;
  }, [statuses]);

// [XG-CUSTOM 2026-12-06] 远程 host 的可用性口径（取代前缀白名单）：
//   远端能给出安装状态 → 用远端的；给不出（客户端探测 remoteRuntimeUnavailable）→
//   信任**远端广告的 agent 列表**。原因：依赖装在远端 Linux，客户端本来就探测不到；
//   旧的前缀白名单（xiangwo/deepseek）会把 pd-* 新入口全挡在列表外。
//   官方 agent 是否可用由远端服务器自己决定，客户端不再二次猜测。

  const installedAgents = useMemo(
  // [XG-CUSTOM] 项我：可用性判定（原上游此处为普通回调，我们加了口径）
    () => {
      if (isRemote) {
        // 1) 远端给了可用列表 → 以远端为准；
        // 2) 远端给不出（remoteRuntimeUnavailable）→ 用远端广告的全部 agent。
        if (dependencyData) {
          const available = Object.entries(dependencyData)
            .filter(([, state]) => state.category === 'agent' && state.status === 'available')
            .map(([id]) => id);
          if (available.length > 0) return available;
        }
        return (agents ?? []).map((agent) => agent.id);
      }
      return dependencyData
        ? Object.entries(dependencyData)
            .filter(([, state]) => state.category === 'agent' && state.status === 'available')
            .map(([id]) => id)
        : [];
    },
    [isRemote, agents, dependencyData]
  );

  const assumedInstalledAgents = useMemo(
    () => getAssumedInstalledAgents(value, dependencyData),
    [value, dependencyData]
  );

  const installingAgents = new Set<AgentProviderId>();

  const groups = buildAgentGroups(
    agents ?? [],
    installedAgents,
    assumedInstalledAgents,
    installingAgents,
    getDisabledReason
  );

  async function installAgent(agentId: AgentProviderId): Promise<void> {
    return new Promise((resolve) => {
      install({ id: agentId }, { onSettled: () => resolve() });
    });
  }

  return {
    groups,
    dependencyData,
    installingAgents,
    installAgent,
    isInstalling,
  };
}
