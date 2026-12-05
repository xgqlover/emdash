import type {
  CLIAgentPluginMetadata,
  CLIAgentPluginProvider,
} from '@emdash/core/services/agent-plugins/api/plugins';
import {
  asAgentProviderId,
  LEGACY_AGENT_IDS,
  pluginRegistry,
  type AgentProviderId,
} from '@emdash/plugins/agents';

export function getPlugin(id: string): CLIAgentPluginProvider {
  const plugin = pluginRegistry.get(id);
  if (!plugin) throw new Error(`No plugin found for provider: ${id}`);
  return plugin;
}

export function getPluginMetadata(id: string): CLIAgentPluginMetadata {
  const plugin = pluginRegistry.get(id);
  if (!plugin) throw new Error(`No plugin metadata found for provider: ${id}`);
  return plugin.metadata;
}

export function listPlugins(): CLIAgentPluginProvider[] {
  return pluginRegistry.getAll();
}

/**
 * [XG-CUSTOM 2026-12-05] 可新建/可安装的 agent 列表：剔除 legacy python 入口。
 * legacy 入口（xiangwo-*）只为打开历史会话保留，get/getPlugin 仍可解析。
 */
export function listVisiblePlugins(): CLIAgentPluginProvider[] {
  return pluginRegistry.getAll().filter((p) => !LEGACY_AGENT_IDS.has(p.metadata.id));
}

export function isValidProviderId(value: unknown): value is AgentProviderId {
  return typeof value === 'string' && pluginRegistry.get(value) !== undefined;
}

export function toAgentProviderId(value: string): AgentProviderId {
  if (!isValidProviderId(value)) throw new Error(`Unknown agent provider: ${value}`);
  return asAgentProviderId(value);
}
