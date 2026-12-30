import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Globe, RefreshCw, Store, Trash2 } from "lucide-react";
import { Badge, Button, Input, Tip } from "../../components/ui";
import { InlineError, notify } from "../../components/feedback";
import { SettingsDescription, SettingsGroup, SettingsRow } from "../../components/settings";
import { getRuntime } from "../../runtime/use-runtime";
import { usePluginStore } from "../../features/plugins/plugin-store";

export function PluginMarketplacePanel() {
  const { t } = useTranslation();
  const isDesktop = getRuntime().target === "desktop";
  const marketplaces = usePluginStore((state) => state.marketplaces);
  const workspaceDiscovery = usePluginStore((state) => state.workspaceDiscovery);
  const installed = usePluginStore((state) => state.plugins);
  const addMarketplace = usePluginStore((state) => state.addMarketplace);
  const refreshMarketplace = usePluginStore((state) => state.refreshMarketplace);
  const removeMarketplace = usePluginStore((state) => state.removeMarketplace);
  const installFromMarketplace = usePluginStore((state) => state.installFromMarketplace);

  const [sourceInput, setSourceInput] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const installedKeys = new Set(installed.map((p) => `${p.name.toLowerCase()}@${p.version}`));
  const installedNames = new Set(installed.map((p) => p.name.toLowerCase()));

  const effectiveCatalogs =
    marketplaces.length > 0 ? marketplaces : (workspaceDiscovery?.marketplaces ?? []);

  const handleAdd = async () => {
    const trimmed = sourceInput.trim();
    if (!trimmed) return;
    setBusyId("add");
    setError(null);
    try {
      const catalog = await addMarketplace(trimmed);
      setSourceInput("");
      notify.success(
        t("plugins.marketplace.added", {
          name: catalog.name,
          count: catalog.plugins.length,
        }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const handleRefresh = async (id: string) => {
    setBusyId(`refresh:${id}`);
    setError(null);
    try {
      await refreshMarketplace(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const handleInstall = async (marketplaceId: string, pluginName: string) => {
    setBusyId(`install:${marketplaceId}:${pluginName}`);
    setError(null);
    try {
      const record = await installFromMarketplace(marketplaceId, pluginName);
      notify.success(t("plugins.installed", { name: record.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const normalizedQuery = query.trim().toLowerCase();

  return (
    <div className="flex flex-col gap-3">
      <SettingsGroup>
        <div className="flex flex-col gap-2 p-3">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-foreground">
            <Store size={14} className="text-primary" aria-hidden="true" />
            {t("plugins.marketplace.addSourceTitle")}
          </div>
          <p className="text-[11.5px] text-muted">
            {t("plugins.marketplace.addSourceDescription")}
          </p>
          <div className="flex items-center gap-2">
            <Input
              value={sourceInput}
              onChange={(e) => setSourceInput(e.target.value)}
              placeholder={t("plugins.marketplace.sourcePlaceholder")}
              className="flex-1 font-mono text-[11.5px]"
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleAdd();
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={!isDesktop || !sourceInput.trim() || busyId === "add"}
              onClick={() => void handleAdd()}
            >
              <Globe size={13} />
              {t("plugins.marketplace.add")}
            </Button>
          </div>
        </div>
      </SettingsGroup>

      {error && <InlineError message={error} />}

      {effectiveCatalogs.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-1">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("plugins.marketplace.filterPlaceholder")}
            className="max-w-xs text-[12px]"
          />
          <span className="text-[11px] text-muted">
            {t("plugins.marketplace.catalogCount", { count: effectiveCatalogs.length })}
          </span>
        </div>
      )}

      {effectiveCatalogs.length === 0 ? (
        <SettingsGroup>
          <div className="p-4">
            <SettingsDescription>{t("plugins.marketplace.empty")}</SettingsDescription>
          </div>
        </SettingsGroup>
      ) : (
        effectiveCatalogs.map((catalog) => {
          const filtered = catalog.plugins.filter(
            (entry) =>
              !normalizedQuery ||
              entry.name.toLowerCase().includes(normalizedQuery) ||
              (entry.description ?? "").toLowerCase().includes(normalizedQuery) ||
              (entry.category ?? "").toLowerCase().includes(normalizedQuery),
          );
          const isWorkspaceOnly = !marketplaces.some((m) => m.id === catalog.id);
          return (
            <SettingsGroup key={catalog.id}>
              <SettingsRow
                label={catalog.name}
                description={catalog.source}
                control={
                  <div className="flex items-center gap-1.5">
                    <Badge variant="secondary">{catalog.plugins.length}</Badge>
                    {!isWorkspaceOnly && (
                      <>
                        <Tip content={t("plugins.marketplace.refresh")}>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            disabled={busyId === `refresh:${catalog.id}`}
                            onClick={() => void handleRefresh(catalog.id)}
                          >
                            <RefreshCw size={12} />
                          </Button>
                        </Tip>
                        <Tip content={t("plugins.marketplace.remove")}>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-danger"
                            onClick={() => void removeMarketplace(catalog.id)}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </Tip>
                      </>
                    )}
                  </div>
                }
              />
              <div className="flex flex-col divide-y divide-border border-t border-border">
                {filtered.map((entry) => {
                  const isInstalled =
                    installedKeys.has(`${entry.name.toLowerCase()}@${entry.version ?? ""}`) ||
                    installedNames.has(entry.name.toLowerCase());
                  const busyKey = `install:${catalog.id}:${entry.name}`;
                  return (
                    <div
                      key={`${catalog.id}:${entry.name}`}
                      className="flex items-start justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <strong className="text-[12px] font-semibold text-foreground">
                            {entry.name}
                          </strong>
                          {entry.version && (
                            <span className="text-[11px] text-muted">{entry.version}</span>
                          )}
                          {entry.category && <Badge variant="secondary">{entry.category}</Badge>}
                        </div>
                        {entry.description && (
                          <p className="mt-0.5 text-[11.5px] text-muted">{entry.description}</p>
                        )}
                      </div>
                      {isInstalled ? (
                        <Badge variant="success">{t("plugins.marketplace.installed")}</Badge>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!isDesktop || busyId === busyKey}
                          onClick={() => void handleInstall(catalog.id, entry.name)}
                        >
                          <Download size={12} />
                          {t("plugins.marketplace.install")}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </SettingsGroup>
          );
        })
      )}
    </div>
  );
}
