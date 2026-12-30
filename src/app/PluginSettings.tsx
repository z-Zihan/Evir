import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Download,
  FolderOpen,
  FolderSearch,
  GitBranch,
  Puzzle,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  Badge,
  Button,
  Input,
  Switch,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  Tip,
} from "../components/ui";
import { DangerConfirmDialog, FormDialog, InlineError, notify } from "../components/feedback";
import {
  SettingsDescription,
  SettingsGroup,
  SettingsPage,
  SettingsPageIntro,
  SettingsRow,
} from "../components/settings";
import { getRuntime } from "../runtime/use-runtime";
import type { PluginScope } from "../core/plugins/types";
import { usePluginStore } from "../features/plugins/plugin-store";
import { usePluginContributionStore } from "../features/plugins/plugin-contributions";
import {
  effectivePermissions,
  permissionDiff,
  type PluginRecord,
  type PluginSettingValue,
} from "../features/plugins/plugin-types";
import type { NormalizedPackageInstall } from "../features/plugins/plugin-package-adapter";
import { PluginMarketplacePanel } from "./plugins/PluginMarketplacePanel";
import { PluginRuntimeInspector } from "./plugins/PluginRuntimeInspector";

const SCOPES: PluginScope[] = ["managed", "local", "project", "user"];

export function PluginSettingsPanel() {
  const { t } = useTranslation();
  const isDesktop = getRuntime().target === "desktop";
  const plugins = usePluginStore((state) => state.plugins);
  const load = usePluginStore((state) => state.load);
  const inspectPackageFolder = usePluginStore((state) => state.inspectPackageFolder);
  const installPackage = usePluginStore((state) => state.installPackage);
  const installFromGit = usePluginStore((state) => state.installFromGit);
  const scanWorkspace = usePluginStore((state) => state.scanWorkspace);
  const uninstall = usePluginStore((state) => state.uninstall);
  const setEnabled = usePluginStore((state) => state.setEnabled);
  const setScope = usePluginStore((state) => state.setScope);
  const getSetting = usePluginStore((state) => state.getSetting);
  const setSetting = usePluginStore((state) => state.setSetting);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [gitUrl, setGitUrl] = useState("");
  const [gitRef, setGitRef] = useState("");
  const [gitSubdir, setGitSubdir] = useState("");
  const [installScope, setInstallScope] = useState<PluginScope>("user");
  const [pending, setPending] = useState<NormalizedPackageInstall | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PluginRecord | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  const pickFolder = async () => {
    setBusy(true);
    setError(null);
    try {
      const inspected = await inspectPackageFolder(undefined, installScope);
      setPending(inspected);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message !== "plugins.cancelled") setError(message);
    } finally {
      setBusy(false);
    }
  };

  const handleGitInstall = async () => {
    const trimmed = gitUrl.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const record = await installFromGit({
        url: trimmed,
        ...(gitRef.trim() ? { gitRef: gitRef.trim() } : {}),
        ...(gitSubdir.trim() ? { subdir: gitSubdir.trim() } : {}),
        scope: installScope,
      });
      setGitUrl("");
      setGitRef("");
      setGitSubdir("");
      notify.success(t("plugins.installed", { name: record.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleScanWorkspace = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await scanWorkspace();
      if (result) {
        notify.success(
          t("plugins.runtime.workspaceScanned", {
            skills: result.skills.length,
            commands: result.commands.length,
            agents: result.agents.length,
          }),
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmInstall = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const record = await installPackage(pending);
      setPending(null);
      notify.success(t("plugins.installed", { name: record.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const pendingPermissions = pending
    ? permissionDiff(
        plugins.find((p) => p.id === pending.manifest.id)?.permissions ?? [],
        effectivePermissions(pending.manifest, pending),
      )
    : [];

  return (
    <SettingsPage>
      <SettingsPageIntro
        eyebrow={t("plugins.eyebrow")}
        description={t("plugins.pageDescription")}
      />

      <Tabs defaultValue="installed" className="flex flex-col gap-3">
        <TabsList className="self-start">
          <TabsTab value="installed">{t("plugins.tabs.installed")}</TabsTab>
          <TabsTab value="install">{t("plugins.tabs.install")}</TabsTab>
          <TabsTab value="marketplace">{t("plugins.tabs.marketplace")}</TabsTab>
          <TabsTab value="runtime">{t("plugins.tabs.runtime")}</TabsTab>
        </TabsList>

        <TabsPanel value="installed" className="flex flex-col gap-3">
          <SettingsGroup>
            <div className="flex flex-col gap-2 p-3">
              <strong className="px-1 text-[12px] font-semibold text-foreground">
                {t("plugins.installedTitle")}
              </strong>
              {plugins.length === 0 ? (
                <SettingsDescription className="px-1">
                  {t("plugins.noneInstalled")}
                </SettingsDescription>
              ) : (
                plugins.map((plugin) => (
                  <PluginCard
                    key={plugin.id}
                    plugin={plugin}
                    onToggle={(enabled) =>
                      void setEnabled(plugin.id, enabled).catch(showError(setError))
                    }
                    onScopeChange={(scope) =>
                      void setScope(plugin.id, scope).catch(showError(setError))
                    }
                    onDelete={() => setDeleteTarget(plugin)}
                    getSetting={getSetting}
                    setSetting={setSetting}
                  />
                ))
              )}
            </div>
          </SettingsGroup>
        </TabsPanel>

        <TabsPanel value="install" className="flex flex-col gap-3">
          <SettingsGroup>
            <SettingsRow
              label={t("plugins.installTitle")}
              description={isDesktop ? t("plugins.installDescription") : t("plugins.desktopOnly")}
              control={
                <div className="flex items-center gap-2">
                  <select
                    aria-label={t("plugins.scope")}
                    value={installScope}
                    onChange={(e) => setInstallScope(e.target.value as PluginScope)}
                    className="h-8 rounded-md border border-border bg-surface px-2 text-[11.5px] text-foreground"
                  >
                    {SCOPES.map((scope) => (
                      <option key={scope} value={scope}>
                        {t(`plugins.scopes.${scope}`)}
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!isDesktop || busy}
                    onClick={() => void pickFolder()}
                  >
                    <FolderOpen size={13} />
                    {t("plugins.installFromFolder")}
                  </Button>
                </div>
              }
            />
          </SettingsGroup>

          <SettingsGroup>
            <div className="flex flex-col gap-2.5 p-3">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-foreground">
                <GitBranch size={14} className="text-primary" aria-hidden="true" />
                {t("plugins.gitInstallTitle")}
              </div>
              <p className="text-[11.5px] text-muted">{t("plugins.gitInstallDescription")}</p>
              <div className="flex items-center gap-2">
                <Input
                  value={gitUrl}
                  onChange={(e) => setGitUrl(e.target.value)}
                  placeholder={t("plugins.gitUrlPlaceholder")}
                  className="flex-1 font-mono text-[11.5px]"
                  disabled={!isDesktop || busy}
                />
                <Input
                  value={gitRef}
                  onChange={(e) => setGitRef(e.target.value)}
                  placeholder={t("plugins.gitRefPlaceholder")}
                  className="w-28 font-mono text-[11.5px]"
                  disabled={!isDesktop || busy}
                />
                <Input
                  value={gitSubdir}
                  onChange={(e) => setGitSubdir(e.target.value)}
                  placeholder={t("plugins.gitSubdirPlaceholder")}
                  className="w-32 font-mono text-[11.5px]"
                  disabled={!isDesktop || busy}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isDesktop || !gitUrl.trim() || busy}
                  onClick={() => void handleGitInstall()}
                >
                  <Download size={13} />
                  {t("plugins.gitInstallButton")}
                </Button>
              </div>
            </div>
          </SettingsGroup>

          <SettingsGroup>
            <SettingsRow
              label={t("plugins.runtime.workspaceDiscoveryTitle")}
              description={t("plugins.runtime.workspaceDiscoveryDescription")}
              control={
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!isDesktop || busy}
                  onClick={() => void handleScanWorkspace()}
                >
                  <FolderSearch size={13} />
                  {t("plugins.runtime.scanWorkspace")}
                </Button>
              }
            />
          </SettingsGroup>
        </TabsPanel>

        <TabsPanel value="marketplace">
          <PluginMarketplacePanel />
        </TabsPanel>

        <TabsPanel value="runtime">
          <PluginRuntimeInspector />
        </TabsPanel>
      </Tabs>

      {error && <InlineError message={error} />}

      <FormDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t("plugins.confirmTitle", { name: pending?.manifest.name ?? "" })}
        description={t("plugins.confirmDescription")}
        submitLabel={t("plugins.confirmInstall")}
        busy={busy}
        onSubmit={() => void confirmInstall()}
      >
        <div className="flex flex-col gap-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <Puzzle size={14} aria-hidden="true" className="text-primary" />
            <strong>{pending?.manifest.name}</strong>
            <span className="text-muted">{pending?.manifest.version}</span>
            {pending?.format && <Badge variant="secondary">{pending.format}</Badge>}
            {pending?.manifest.author && (
              <span className="text-muted">· {pending.manifest.author}</span>
            )}
          </div>
          {pending?.manifest.description && (
            <p className="text-muted">{pending.manifest.description}</p>
          )}
          <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-surface-subtle p-3">
            <div className="flex items-center gap-2 text-[12px] font-medium">
              <ShieldAlert size={13} aria-hidden="true" className="text-warning" />
              {t("plugins.permissionsTitle")}
            </div>
            <ul className="ml-5 list-disc text-[11.5px] text-muted">
              {(pendingPermissions.length > 0
                ? pendingPermissions
                : pending
                  ? effectivePermissions(pending.manifest, pending)
                  : []
              ).map((permission) => (
                <li key={permission}>{t(`plugins.permission.${permission}`)}</li>
              ))}
            </ul>
            {pending && pendingPermissions.length === 0 && (
              <p className="text-[11px] text-muted">{t("plugins.noNewPermissions")}</p>
            )}
            {pending && pending.truncatedSkills.length > 0 && (
              <p className="text-[11px] text-muted">
                {t("plugins.skillsTruncated", { ids: pending.truncatedSkills.join(", ") })}
              </p>
            )}
            <p className="text-[11px] text-muted">{t("plugins.permissionsFootnote")}</p>
          </div>
          <div className="text-[11px] text-muted">
            {t("plugins.sourceLabel")}: <code>{pending?.sourcePath}</code>
          </div>
        </div>
      </FormDialog>

      <DangerConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t("plugins.deleteTitle")}
        description={t("plugins.deleteDescription", { name: deleteTarget?.name ?? "" })}
        confirmLabel={t("plugins.deleteConfirm")}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await uninstall(deleteTarget.id);
            notify.success(t("plugins.uninstalled", { name: deleteTarget.name }));
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </SettingsPage>
  );
}

function showError(setError: (message: string | null) => void) {
  return (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
}

function PluginCard({
  plugin,
  onToggle,
  onScopeChange,
  onDelete,
  getSetting,
  setSetting,
}: {
  plugin: PluginRecord;
  onToggle: (enabled: boolean) => void;
  onScopeChange: (scope: PluginScope) => void;
  onDelete: () => void;
  getSetting: (
    pluginId: string,
    key: string,
    fallback: PluginSettingValue,
  ) => Promise<PluginSettingValue>;
  setSetting: (pluginId: string, key: string, value: PluginSettingValue) => Promise<void>;
}) {
  const { t } = useTranslation();
  const slashCommands = usePluginContributionStore((state) =>
    state.slashCommands.filter((command) => command.pluginId === plugin.id),
  );
  const settingsSchema = plugin.manifest.contributes?.settings ?? [];
  const [values, setValues] = useState<Record<string, PluginSettingValue>>({});

  useEffect(() => {
    let mounted = true;
    void Promise.all(
      settingsSchema.map(
        async (setting) =>
          [setting.key, await getSetting(plugin.id, setting.key, setting.default)] as const,
      ),
    ).then((entries) => {
      if (mounted) setValues(Object.fromEntries(entries));
    });
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugin.id]);

  const commit = (key: string, value: PluginSettingValue) => {
    setValues((current) => ({ ...current, [key]: value }));
    void setSetting(plugin.id, key, value);
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Puzzle size={14} aria-hidden="true" className="shrink-0 text-primary/80" />
        <strong className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-foreground">
          {plugin.name}
        </strong>
        <span className="shrink-0 text-[11px] text-muted">{plugin.version}</span>
        {plugin.format && <Badge variant="secondary">{plugin.format}</Badge>}
        <select
          aria-label={t("plugins.scope")}
          value={plugin.scope ?? "user"}
          onChange={(e) => onScopeChange(e.target.value as PluginScope)}
          className="h-6 rounded border border-border bg-surface-subtle px-1.5 text-[10.5px] text-muted"
        >
          {SCOPES.map((scope) => (
            <option key={scope} value={scope}>
              {t(`plugins.scopes.${scope}`)}
            </option>
          ))}
        </select>
        <Badge variant={plugin.enabled ? "success" : "secondary"}>
          {plugin.enabled ? t("plugins.statusEnabled") : t("plugins.statusDisabled")}
        </Badge>
        <Tip content={t("plugins.delete")}>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-danger"
            aria-label={t("plugins.delete")}
            onClick={onDelete}
          >
            <Trash2 size={13} />
          </Button>
        </Tip>
        <Switch
          checked={plugin.enabled}
          onCheckedChange={onToggle}
          aria-label={t("plugins.toggleLabel", { name: plugin.name })}
        />
      </div>
      {plugin.description && (
        <p className="text-[11.5px] leading-relaxed text-muted">{plugin.description}</p>
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        {plugin.permissions.map((permission) => (
          <span
            key={permission}
            className="rounded-md border border-border bg-surface px-1.5 py-px"
          >
            {t(`plugins.permission.${permission}`)}
          </span>
        ))}
        {(plugin.agents?.length ?? 0) > 0 && (
          <span>· {plugin.agents?.map((a) => `@${a.name}`).join(" ")}</span>
        )}
        {(plugin.hooks?.length ?? 0) > 0 && (
          <span>· {t("plugins.runtime.hookBadge", { count: plugin.hooks?.length ?? 0 })}</span>
        )}
        {slashCommands.length > 0 && (
          <span>· {slashCommands.map((command) => `/${command.id}`).join(" ")}</span>
        )}
      </div>
      {settingsSchema.length > 0 && (
        <div className="mt-1 flex flex-col gap-2 border-t border-border pt-2">
          {settingsSchema.map((setting) => {
            const current = values[setting.key] ?? setting.default;
            if (setting.type === "boolean") {
              return (
                <div
                  key={setting.key}
                  className="flex items-center justify-between gap-2 text-[11.5px]"
                >
                  <span className="text-foreground">{setting.label}</span>
                  <Switch
                    checked={Boolean(current)}
                    onCheckedChange={(checked) => commit(setting.key, checked)}
                    aria-label={setting.label}
                  />
                </div>
              );
            }
            if (setting.type === "select") {
              return (
                <label
                  key={setting.key}
                  className="flex items-center justify-between gap-2 text-[11.5px]"
                >
                  <span className="text-foreground">{setting.label}</span>
                  <select
                    value={String(current)}
                    onChange={(e) => commit(setting.key, e.target.value)}
                    className="h-7 rounded-md border border-border bg-surface px-2 text-[11.5px] text-foreground"
                  >
                    {setting.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            return (
              <label
                key={setting.key}
                className="flex items-center justify-between gap-2 text-[11.5px]"
              >
                <span className="text-foreground">{setting.label}</span>
                <Input
                  type={setting.type === "number" ? "number" : "text"}
                  value={String(current)}
                  onChange={(e) =>
                    commit(
                      setting.key,
                      setting.type === "number" ? Number(e.target.value) : e.target.value,
                    )
                  }
                  className="h-7 max-w-[200px] text-[11.5px]"
                />
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}
