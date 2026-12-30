import { useTranslation } from "react-i18next";
import {
  Bot,
  FolderSearch,
  Plug,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Webhook,
  Zap,
} from "lucide-react";
import { Badge, Button } from "../../components/ui";
import { SettingsDescription, SettingsGroup } from "../../components/settings";
import { getRuntime } from "../../runtime/use-runtime";
import { sharedPluginHooksEngine } from "../../core/plugins/hooks-engine";
import { usePluginStore } from "../../features/plugins/plugin-store";
import { usePluginContributionStore } from "../../features/plugins/plugin-contributions";
import { listActivePluginLspServers } from "../../features/plugins/plugin-runtime-bridge";

export function PluginRuntimeInspector() {
  const { t } = useTranslation();
  const isDesktop = getRuntime().target === "desktop";
  const plugins = usePluginStore((state) => state.plugins);
  const workspaceDiscovery = usePluginStore((state) => state.workspaceDiscovery);
  const scanWorkspace = usePluginStore((state) => state.scanWorkspace);
  const slashCommands = usePluginContributionStore((state) => state.slashCommands);

  const enabledPlugins = plugins.filter((p) => p.enabled);
  const activeHooks = sharedPluginHooksEngine.listActiveRules();
  const recentAudit = sharedPluginHooksEngine.recentAudit(15);
  const customAgents = [
    ...enabledPlugins.flatMap((p) => p.agents ?? []),
    ...(workspaceDiscovery?.agents ?? []),
  ];
  const bundledMcp = [
    ...enabledPlugins.flatMap((p) => p.mcpServers ?? []),
    ...(workspaceDiscovery?.mcpServers ?? []),
  ];
  const lspServers = listActivePluginLspServers();

  return (
    <div className="flex flex-col gap-3">
      <SettingsGroup>
        <div className="flex items-center justify-between gap-3 p-3">
          <div className="flex items-center gap-2">
            <FolderSearch size={14} className="text-primary" aria-hidden="true" />
            <div>
              <div className="text-[12px] font-semibold text-foreground">
                {t("plugins.runtime.workspaceDiscoveryTitle")}
              </div>
              <p className="text-[11px] text-muted">
                {t("plugins.runtime.workspaceDiscoveryDescription")}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!isDesktop}
            onClick={() => void scanWorkspace()}
          >
            <RefreshCw size={12} />
            {t("plugins.runtime.scanWorkspace")}
          </Button>
        </div>
        {workspaceDiscovery && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-3 py-2 text-[11px] text-muted">
            <Badge variant="secondary">
              {t("plugins.runtime.skillsCount", { count: workspaceDiscovery.skills.length })}
            </Badge>
            <Badge variant="secondary">
              {t("plugins.runtime.commandsCount", { count: workspaceDiscovery.commands.length })}
            </Badge>
            <Badge variant="secondary">
              {t("plugins.runtime.agentsCount", { count: workspaceDiscovery.agents.length })}
            </Badge>
            {workspaceDiscovery.agentsMd && <Badge variant="success">AGENTS.md</Badge>}
            {workspaceDiscovery.claudeMd && <Badge variant="success">CLAUDE.md</Badge>}
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup>
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-foreground">
            <Zap size={13} className="text-warning" aria-hidden="true" />
            {t("plugins.runtime.hooksTitle", { count: activeHooks.length })}
          </div>
          {activeHooks.length === 0 ? (
            <SettingsDescription>{t("plugins.runtime.hooksEmpty")}</SettingsDescription>
          ) : (
            <div className="flex flex-col gap-1">
              {activeHooks.map(({ pluginId, rule }, idx) => (
                <div
                  key={`${pluginId}:${rule.event}:${idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-subtle px-2.5 py-1.5 text-[11.5px]"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{rule.event}</Badge>
                    <span className="font-medium text-foreground">{pluginId}</span>
                    {rule.matcher && (
                      <code className="text-[11px] text-muted">/{rule.matcher}/</code>
                    )}
                  </div>
                  <span className="text-[11px] text-muted">
                    {rule.handlers.map((h) => h.type).join(", ")}
                  </span>
                </div>
              ))}
            </div>
          )}
          {recentAudit.length > 0 && (
            <div className="mt-1 flex flex-col gap-1">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
                <ShieldCheck size={12} aria-hidden="true" />
                {t("plugins.runtime.recentHookAudit")}
              </div>
              {recentAudit.slice(0, 6).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-2 text-[11px] text-muted"
                >
                  <span className="truncate">
                    [{entry.pluginId}] {entry.event} · {entry.handlerType} → {entry.decision}
                  </span>
                  <span className="shrink-0 font-mono">{entry.durationMs}ms</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <SettingsGroup>
        <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Bot size={13} className="text-primary" aria-hidden="true" />
              {t("plugins.runtime.subagentsTitle", { count: customAgents.length })}
            </div>
            {customAgents.length === 0 ? (
              <p className="text-[11.5px] text-muted">{t("plugins.runtime.none")}</p>
            ) : (
              customAgents.map((agent) => (
                <div
                  key={agent.id}
                  className="rounded-lg border border-border bg-surface-subtle px-2.5 py-1.5 text-[11.5px]"
                >
                  <div className="font-medium text-foreground">{agent.name}</div>
                  <div className="truncate text-[11px] text-muted">{agent.description}</div>
                </div>
              ))
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Terminal size={13} className="text-primary" aria-hidden="true" />
              {t("plugins.runtime.commandsTitle", { count: slashCommands.length })}
            </div>
            {slashCommands.length === 0 ? (
              <p className="text-[11.5px] text-muted">{t("plugins.runtime.none")}</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {slashCommands.map((cmd) => (
                  <Badge key={`${cmd.pluginId}:${cmd.id}`} variant="secondary">
                    /{cmd.id}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Plug size={13} className="text-primary" aria-hidden="true" />
              {t("plugins.runtime.mcpTitle", { count: bundledMcp.length })}
            </div>
            {bundledMcp.length === 0 ? (
              <p className="text-[11.5px] text-muted">{t("plugins.runtime.none")}</p>
            ) : (
              bundledMcp.map(({ id, config }) => (
                <div
                  key={id}
                  className="flex items-center justify-between rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-[11.5px]"
                >
                  <span className="truncate font-mono text-foreground">{id}</span>
                  <Badge variant="secondary">{config.transport}</Badge>
                </div>
              ))
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
              <Webhook size={13} className="text-primary" aria-hidden="true" />
              {t("plugins.runtime.lspTitle", { count: lspServers.length })}
            </div>
            {lspServers.length === 0 ? (
              <p className="text-[11.5px] text-muted">{t("plugins.runtime.none")}</p>
            ) : (
              lspServers.map(({ pluginId, server }) => (
                <div
                  key={`${pluginId}:${server.id}`}
                  className="flex items-center justify-between rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-[11.5px]"
                >
                  <span className="truncate text-foreground">{server.name ?? server.id}</span>
                  <span className="text-[11px] text-muted">
                    {(server.languages ?? Object.values(server.extensionToLanguage)).join(", ")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}
