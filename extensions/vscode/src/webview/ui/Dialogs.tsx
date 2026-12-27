/**
 * The three dialogs (provider profiles, conversation history, settings). They stay native
 * <dialog> elements — VS Code users expect the modal focus trap, and the QA harness relies on the
 * ids — but their contents are React so the forms share the shadcn primitives with the rest.
 */
import { Download, Pencil, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { parseIdleTimeoutInput } from "../../idle-timeout";
import type { Strings } from "../../localization";
import type { ProviderDraft, ProviderConfig } from "../../types";
import { post, type State } from "../main";
import { IdleTimeoutField } from "./IdleTimeoutField";
import { McpSettings } from "./McpSettings";
import { SkillsSettings } from "./SkillsSettings";
import { sessionUsageSuffix, UsageTotalLine } from "./Usage";
import { Button, Checkbox, Field, Input, Select, Textarea, TwoStepDelete } from "./primitives";

const PROTOCOLS: Array<{ id: ProviderConfig["protocolId"]; label: string }> = [
  { id: "openai-compatible-chat", label: "OpenAI-compatible Chat" },
  { id: "openai-chat-completions", label: "OpenAI Chat Completions" },
  { id: "openai-responses", label: "OpenAI Responses" },
  { id: "anthropic-messages", label: "Anthropic Messages" },
  { id: "gemini-generate-content", label: "Gemini GenerateContent" },
  { id: "ollama-native", label: "Ollama" },
];

/** Opens a dialog by id (the header / composer call this). Exported for the QA harness too. */
export function openDialog(id: string): void {
  const dialog = document.getElementById(id) as HTMLDialogElement | null;
  if (dialog && !dialog.open) dialog.showModal();
}

function DialogShell({
  id,
  closeId,
  titleId,
  title,
  onClose,
  children,
  wide,
}: {
  id: string;
  closeId: string;
  titleId: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <dialog
      id={id}
      aria-labelledby={titleId}
      className={
        wide
          ? "w-[min(520px,calc(100vw-24px))] rounded-lg border border-border bg-surface-elevated p-0 text-foreground shadow-2xl backdrop:bg-black/35"
          : "w-[min(440px,calc(100vw-24px))] rounded-lg border border-border bg-surface-elevated p-0 text-foreground shadow-2xl backdrop:bg-black/35"
      }
    >
      <div className="flex items-center justify-between border-b border-border py-2.5 pl-4 pr-2.5 text-[13px] font-semibold">
        <span id={titleId}>{title}</span>
        <Button
          id={closeId}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close"
          title="Close"
          onClick={onClose}
          className="text-muted hover:text-foreground"
        >
          <X className="size-4" />
        </Button>
      </div>
      {children}
    </dialog>
  );
}

// ---------- Provider profiles ----------

interface ProviderForm {
  id?: string | undefined;
  name: string;
  protocolId: ProviderConfig["protocolId"];
  baseUrl: string;
  modelId: string;
  reasoningEffort: "off" | "low" | "medium" | "high";
  temperature: string;
  /** Raw text of the idle-timeout field; "" = default. */
  idleTimeout: string;
  toolCalling: boolean;
}

function formFrom(profile: ProviderConfig | undefined): ProviderForm {
  return {
    id: profile?.id,
    name: profile?.name ?? "",
    protocolId: profile?.protocolId ?? "openai-compatible-chat",
    baseUrl: profile?.baseUrl ?? "https://api.openai.com/v1",
    modelId: profile?.modelId ?? "",
    reasoningEffort: profile?.reasoningEffort ?? "off",
    temperature: profile?.temperature !== undefined ? String(profile.temperature) : "",
    idleTimeout:
      profile?.idleTimeoutSeconds !== undefined ? String(profile.idleTimeoutSeconds) : "",
    toolCalling: Boolean(profile?.toolCalling),
  };
}

function draftFrom(form: ProviderForm, saveAsNew: boolean): ProviderDraft {
  const id = saveAsNew ? undefined : form.id;
  const temperature = Number(form.temperature);
  // The field blocks submission while invalid, so only a valid value (or blank) reaches here.
  const idle = parseIdleTimeoutInput(form.idleTimeout);
  return {
    ...(id ? { id } : {}),
    name: form.name.trim() || form.modelId.trim() || "Model",
    protocolId: form.protocolId,
    baseUrl: form.baseUrl,
    modelId: form.modelId,
    reasoningEffort: form.reasoningEffort,
    ...(form.temperature !== "" && !Number.isNaN(temperature) ? { temperature } : {}),
    ...(idle.ok && idle.value !== undefined ? { idleTimeoutSeconds: idle.value } : {}),
    toolCalling: form.toolCalling,
  };
}

export function ProviderDialog({ state, labels }: { state: State; labels: Strings }) {
  const [form, setForm] = useState<ProviderForm>(formFrom(undefined));
  const [apiKey, setApiKey] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // Open automatically until a provider is configured (the host tells us via `open-config`).
  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (
        event as CustomEvent<{ type: string; editId?: string; profile?: ProviderConfig }>
      ).detail;
      if (message?.type !== "open-config") return;
      const editId = message.editId;
      // Editing a non-active profile: the host attaches the full record. Otherwise edit the active one.
      const profile = message.profile ?? (editId ? undefined : state.config);
      setForm(formFrom(profile));
      setApiKey(""); // never carry another profile's key into this form
      setDismissed(false);
      openDialog("provider-dialog");
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, [state.config, state.profiles, state.activeProfileId]);

  // Close after a successful save: the host confirms with a `notice` carrying code "configured"
  // (structural, not a string match on the localized text).
  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (event as CustomEvent<{ type: string; code?: string }>).detail;
      if (message?.type === "notice" && message.code === "configured") {
        (document.getElementById("provider-dialog") as HTMLDialogElement | null)?.close();
      }
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, []);

  // First run: no provider yet → open once. Wait for the host's first state (ready handshake)
  // so an existing configuration is not mistaken for "unconfigured" (empty form over real data).
  const [hostReady, setHostReady] = useState(false);
  useEffect(() => {
    // `state` messages are consumed by the app root and not re-dispatched; listen to the channel.
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type === "state") setHostReady(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  useEffect(() => {
    if (!hostReady || dismissed || state.loadError) return;
    if (!state.configured && !state.config && state.profiles.length === 0) {
      setForm(formFrom(undefined));
      openDialog("provider-dialog");
    }
  }, [
    hostReady,
    state.configured,
    state.config,
    state.profiles.length,
    state.loadError,
    dismissed,
  ]);
  // Opening via the header / settings / host `open-config` (no editId): edit the active profile.
  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (event as CustomEvent<{ type: string; editId?: string }>).detail;
      if (message?.type !== "open-config" || message.editId) return;
      setForm(formFrom(state.config));
      setApiKey("");
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, [state.config]);

  const dialogEl = () => document.getElementById("provider-dialog") as HTMLDialogElement | null;
  const close = () => dialogEl()?.close();
  // Any close path (✕, Esc, programmatic) marks it dismissed so a state refresh does not reopen it.
  useEffect(() => {
    const el = dialogEl();
    if (!el) return;
    const onClose = () => setDismissed(true);
    el.addEventListener("close", onClose);
    return () => el.removeEventListener("close", onClose);
  }, []);
  const submit = (saveAsNew: boolean) => {
    if (!formRef.current?.reportValidity()) return;
    post({
      type: "configure",
      config: draftFrom(form, saveAsNew),
      apiKey,
      // A copy with the key field left blank keeps the source profile's key (as the hint says).
      ...(saveAsNew && form.id ? { keyFrom: form.id } : {}),
    });
    setApiKey("");
  };
  const pick = (profile: ProviderConfig | undefined) => {
    setForm(formFrom(profile));
    setApiKey("");
  };
  const editFromList = (id: string) => {
    // The list only carries {id, name, modelId, protocolId}; the active one is in state.config,
    // anything else has to be requested from the host (it replies with open-config{editId}).
    const full = state.config?.id === id ? state.config : undefined;
    if (full) pick(full);
    else post({ type: "edit-profile", id });
  };

  return (
    <DialogShell
      id="provider-dialog"
      closeId="close-config"
      titleId="provider-title"
      title={labels.configure}
      onClose={close}
      wide
    >
      <form
        id="provider-form"
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          submit(false);
        }}
        className="grid gap-2.5 p-4"
      >
        {state.profiles.length >= 2 && (
          <div id="profile-chips" className="flex flex-wrap gap-1.5">
            {state.profiles.map((profile) => (
              <Badge
                key={profile.id}
                variant={profile.id === form.id ? "default" : "outline"}
                className="gap-1 pr-1"
              >
                <span>
                  {profile.name}
                  {profile.id === state.activeProfileId ? ` (${labels.activeProfile})` : ""}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  title={labels.configure}
                  aria-label={labels.configure}
                  onClick={() => editFromList(profile.id)}
                  className="text-muted hover:text-foreground"
                >
                  <Pencil className="size-3" />
                </Button>
                <TwoStepDelete
                  title={labels.deleteProfile}
                  onConfirm={() => {
                    post({ type: "delete-profile", id: profile.id });
                    pick(undefined);
                  }}
                />
              </Badge>
            ))}
          </div>
        )}
        <Field caption={labels.profileName} htmlFor="profile-name">
          <Input
            id="profile-name"
            required
            maxLength={40}
            autoComplete="off"
            placeholder={labels.profileNamePlaceholder}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field caption={labels.protocol} htmlFor="protocol">
          <Select
            id="protocol"
            value={form.protocolId}
            onChange={(e) =>
              setForm({ ...form, protocolId: e.target.value as ProviderForm["protocolId"] })
            }
          >
            {PROTOCOLS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field caption={labels.baseUrl} htmlFor="base-url">
          <Input
            id="base-url"
            type="url"
            required
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          />
        </Field>
        <Field caption={labels.model} htmlFor="model-input">
          <Input
            id="model-input"
            required
            autoComplete="off"
            value={form.modelId}
            onChange={(e) => setForm({ ...form, modelId: e.target.value })}
          />
        </Field>
        <Field caption={labels.apiKey} htmlFor="api-key">
          <Input
            id="api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </Field>
        <p className="-mt-1 text-[11px] text-muted">{labels.apiKeyHint}</p>
        <div className="grid grid-cols-2 gap-2.5">
          <Field caption={labels.reasoning} htmlFor="reasoning">
            <Select
              id="reasoning"
              value={form.reasoningEffort}
              onChange={(e) =>
                setForm({
                  ...form,
                  reasoningEffort: e.target.value as ProviderForm["reasoningEffort"],
                })
              }
            >
              <option value="off">{labels.reasoningOff}</option>
              <option value="low">{labels.reasoningLow}</option>
              <option value="medium">{labels.reasoningMedium}</option>
              <option value="high">{labels.reasoningHigh}</option>
            </Select>
          </Field>
          <Field caption={labels.temperature} htmlFor="temperature">
            <Input
              id="temperature"
              type="number"
              min="0"
              max="2"
              step="0.1"
              placeholder="—"
              value={form.temperature}
              onChange={(e) => setForm({ ...form, temperature: e.target.value })}
            />
          </Field>
        </div>
        <IdleTimeoutField
          value={form.idleTimeout}
          onChange={(idleTimeout) => setForm({ ...form, idleTimeout })}
          labels={labels}
        />
        <label className="flex items-center gap-2 text-[12.5px]">
          <Checkbox
            id="tool-calling"
            aria-label={labels.toolCalling}
            checked={form.toolCalling}
            onCheckedChange={(checked) => setForm({ ...form, toolCalling: Boolean(checked) })}
          />
          {labels.toolCalling}
        </label>
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          <Button
            id="test-provider"
            type="button"
            variant="ghost"
            size="sm"
            className="mr-auto text-muted"
            onClick={() => {
              if (formRef.current?.reportValidity())
                post({ type: "test-provider", config: draftFrom(form, false), apiKey });
            }}
          >
            {labels.test}
          </Button>
          {form.id && (
            <Button
              id="save-as-new"
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => submit(true)}
            >
              {labels.saveAsNew}
            </Button>
          )}
          <Button id="cancel-config" type="button" variant="secondary" size="sm" onClick={close}>
            {labels.cancel}
          </Button>
          <Button type="submit" variant="primary" size="sm">
            {labels.save}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

// ---------- Sessions ----------

export function SessionsDialog({ state, labels }: { state: State; labels: Strings }) {
  const dialog = () => document.getElementById("sessions-dialog") as HTMLDialogElement | null;
  return (
    <DialogShell
      id="sessions-dialog"
      closeId="close-sessions"
      titleId="sessions-title"
      title={labels.sessionsTitle}
      onClose={() => dialog()?.close()}
    >
      <div className="px-3 pt-2.5">
        <Button
          id="sessions-new"
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            post({ type: "new-session" });
            dialog()?.close();
          }}
        >
          <Plus className="size-3.5" />
          {labels.newConversation}
        </Button>
      </div>
      <div id="sessions-list" className="grid gap-0.5 p-2">
        {state.sessions.map((session) => (
          <div
            key={session.id}
            data-id={session.id}
            tabIndex={0}
            role="button"
            className={"session-row" + (session.id === state.activeSessionId ? " active" : "")}
            onClick={() => {
              post({ type: "select-session", id: session.id });
              dialog()?.close();
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return; // inner controls handle their own keys
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                post({ type: "select-session", id: session.id });
                dialog()?.close();
              }
            }}
          >
            <div className="min-w-0">
              <div className="truncate text-[12.5px] font-semibold text-foreground">
                {session.title || labels.untitled}
              </div>
              <div className="truncate text-[11px] text-muted">
                {new Date(session.updatedAt).toLocaleString()}
                {session.mode ? ` · ${session.mode === "agent" ? labels.agent : labels.ask}` : ""}
                {sessionUsageSuffix(labels, session.usage)}
              </div>
            </div>
            <div
              className="flex gap-0.5"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <SessionRename session={session} labels={labels} />
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                title={labels.exportConversation}
                aria-label={labels.exportConversation}
                onClick={() => post({ type: "export-session", id: session.id })}
                className="text-muted hover:text-foreground"
              >
                <Download className="size-3" />
              </Button>
              <TwoStepDelete
                title={labels.deleteConversation}
                onConfirm={() => post({ type: "delete-session", id: session.id })}
              />
            </div>
          </div>
        ))}
      </div>
    </DialogShell>
  );
}

function SessionRename({
  session,
  labels,
}: {
  session: { id: string; title: string };
  labels: Strings;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(session.title);
  if (!editing) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={labels.renameConversation}
        aria-label={labels.renameConversation}
        onClick={() => {
          setValue(session.title);
          setEditing(true);
        }}
        className="text-muted hover:text-foreground"
      >
        <Pencil className="size-3" />
      </Button>
    );
  }
  return (
    <Input
      autoFocus
      value={value}
      maxLength={120}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (value.trim()) post({ type: "rename-session", id: session.id, title: value.trim() });
          setEditing(false);
        }
        if (e.key === "Escape") setEditing(false);
      }}
      onBlur={() => setEditing(false)}
      aria-label={labels.renameConversation}
      className="h-7 w-28 text-[12px]"
    />
  );
}

// ---------- Settings ----------

export function SettingsDialog({ state, labels }: { state: State; labels: Strings }) {
  const [fbTitle, setFbTitle] = useState("");
  const [fbBody, setFbBody] = useState("");
  const [fbDiag, setFbDiag] = useState(true);
  const [fbBusy, setFbBusy] = useState(false);
  const [fbToken, setFbToken] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const dialog = () => document.getElementById("settings-dialog") as HTMLDialogElement | null;

  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (event as CustomEvent<{ type: string; hasToken?: boolean }>).detail;
      if (message?.type === "feedback-token") setHasToken(Boolean(message.hasToken));
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, []);

  const update = (key: string, value: string | number | boolean) =>
    post({ type: "update-setting", key: key as never, value });
  // A state may arrive without the newer settings fields (older host, partial push); never let
  // that blank the whole panel.
  const autoApprove = state.settings.autoApprove ?? {
    edits: false,
    safeCommands: false,
    allCommands: false,
  };

  return (
    <DialogShell
      id="settings-dialog"
      closeId="close-settings"
      titleId="settings-title"
      title={labels.settingsTitle}
      onClose={() => dialog()?.close()}
      wide
    >
      <Tabs defaultValue="conversation" className="gap-0">
        <TabsList
          aria-labelledby="settings-title"
          className="w-full flex-wrap justify-start rounded-none border-b border-border bg-transparent p-0 px-4"
        >
          <TabsTab value="conversation" className="shrink-0 whitespace-nowrap pt-3">
            {labels.settingsTabConversation}
          </TabsTab>
          <TabsTab value="skills" className="shrink-0 whitespace-nowrap pt-3">
            {labels.settingsTabSkills}
          </TabsTab>
          <TabsTab value="mcp" className="shrink-0 whitespace-nowrap pt-3">
            {labels.settingsTabMcp}
          </TabsTab>
          <TabsTab value="feedback" className="shrink-0 whitespace-nowrap pt-3">
            {labels.settingsTabFeedback}
          </TabsTab>
          <TabsTab value="about" className="shrink-0 whitespace-nowrap pt-3">
            {labels.settingsTabAbout}
          </TabsTab>
        </TabsList>

        <TabsPanel value="conversation">
          <form id="settings-form" className="grid gap-3 p-4" onSubmit={(e) => e.preventDefault()}>
            <Field caption={labels.defaultMode} htmlFor="setting-default-mode">
              <Select
                id="setting-default-mode"
                value={state.settings.defaultMode}
                onChange={(e) => update("evir.defaultMode", e.target.value)}
              >
                <option value="ask">{labels.ask}</option>
                <option value="agent">{labels.agent}</option>
              </Select>
            </Field>
            <Field caption={labels.languageLabel} htmlFor="setting-language">
              <Select
                id="setting-language"
                value={state.settings.language}
                onChange={(e) => update("evir.language", e.target.value)}
              >
                <option value="auto">{labels.languageAuto}</option>
                <option value="en">English</option>
                <option value="zh">中文</option>
              </Select>
            </Field>
            <Field caption={labels.sendKey} htmlFor="setting-send-key">
              <Select
                id="setting-send-key"
                value={state.settings.sendKey}
                onChange={(e) => update("evir.sendKey", e.target.value)}
              >
                <option value="mod+enter">{labels.sendKeyMod}</option>
                <option value="enter">{labels.sendKeyEnter}</option>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field caption={labels.maxSteps} htmlFor="setting-max-steps">
                <Input
                  id="setting-max-steps"
                  type="number"
                  min="1"
                  max="50"
                  step="1"
                  value={state.settings.maxSteps}
                  onChange={(e) => update("evir.agent.maxSteps", Number(e.target.value) || 10)}
                />
              </Field>
              <label className="flex items-center gap-2 self-end pb-1 text-[12.5px]">
                <Checkbox
                  id="setting-show-activity"
                  aria-label={labels.showActivity}
                  checked={state.settings.showActivity}
                  onCheckedChange={(checked) => update("evir.agent.showActivity", Boolean(checked))}
                />
                {labels.showActivity}
              </label>
            </div>
            <Field caption={labels.rulesLabel} htmlFor="setting-rules">
              <Textarea
                id="setting-rules"
                rows={4}
                placeholder={labels.rulesPlaceholder}
                defaultValue={state.settings.rules ?? ""}
                onBlur={(e) => update("evir.rules", e.target.value)}
                className="field-sizing-content min-h-20 resize-none font-mono text-[11.5px]"
              />
            </Field>
            <section className="mt-1 border-t border-border pt-3">
              <h2 className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                {labels.autoApproveTitle}
              </h2>

              <p className="mb-2 text-[11px] text-muted">{labels.autoApproveHint}</p>
              <div className="grid gap-2">
                <label className="flex items-start gap-2 text-[12.5px]">
                  <Checkbox
                    id="setting-auto-approve-edits"
                    className="mt-0.5"
                    aria-label={labels.autoApproveEdits}
                    checked={autoApprove.edits}
                    onCheckedChange={(checked) =>
                      update("evir.autoApprove.edits", Boolean(checked))
                    }
                  />
                  <span>
                    {labels.autoApproveEdits}
                    <span className="block text-[11px] text-muted">
                      {labels.autoApproveEditsHint}
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2 text-[12.5px]">
                  <Checkbox
                    id="setting-auto-approve-safe"
                    className="mt-0.5"
                    aria-label={labels.autoApproveSafe}
                    checked={autoApprove.safeCommands}
                    onCheckedChange={(checked) =>
                      update("evir.autoApprove.safeCommands", Boolean(checked))
                    }
                  />
                  <span>
                    {labels.autoApproveSafe}
                    <span className="block text-[11px] text-muted">
                      {labels.autoApproveSafeHint}
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2 text-[12.5px]">
                  <Checkbox
                    id="setting-auto-approve-all"
                    className="mt-0.5"
                    aria-label={labels.autoApproveAll}
                    checked={autoApprove.allCommands}
                    onCheckedChange={(checked) =>
                      update("evir.autoApprove.allCommands", Boolean(checked))
                    }
                  />
                  <span>
                    {labels.autoApproveAll}
                    <span className="block text-[11px] text-muted">
                      {labels.autoApproveAllHint}
                    </span>
                  </span>
                </label>
              </div>
            </section>
            <section id="usage-settings" className="border-t border-border pt-3">
              <h2 className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                {labels.usageTitle}
              </h2>
              <div className="flex items-center gap-2">
                <UsageTotalLine total={state.usage.total} labels={labels} />
                <Button
                  id="reset-usage"
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ml-auto shrink-0"
                  disabled={state.usage.total.calls === 0}
                  onClick={() => post({ type: "reset-usage" })}
                >
                  {labels.resetUsage}
                </Button>
              </div>
              <p className="mt-1 text-[11px] text-muted">{labels.usageHint}</p>
            </section>
            <div className="flex justify-end">
              <Button
                id="settings-done"
                type="button"
                variant="primary"
                size="sm"
                onClick={() => dialog()?.close()}
              >
                {labels.done}
              </Button>
            </div>
          </form>
        </TabsPanel>

        <TabsPanel value="skills">
          <SkillsSettings state={state} labels={labels} />
        </TabsPanel>

        <TabsPanel value="mcp">
          <McpSettings state={state} labels={labels} />
        </TabsPanel>

        <TabsPanel value="feedback">
          <div className="grid gap-1.5 p-4">
            <Input
              id="fb-title"
              type="text"
              maxLength={120}
              placeholder={labels.feedbackTitlePlaceholder}
              value={fbTitle}
              onChange={(e) => setFbTitle(e.target.value)}
            />
            <Textarea
              id="fb-body"
              rows={4}
              placeholder={labels.feedbackBodyPlaceholder}
              value={fbBody}
              onChange={(e) => setFbBody(e.target.value)}
              className="field-sizing-content min-h-20 resize-none"
            />
            <label className="flex items-center gap-2 text-[12.5px]">
              <Checkbox
                id="fb-diag"
                aria-label={labels.feedbackDiagnostics}
                checked={fbDiag}
                onCheckedChange={(checked) => setFbDiag(Boolean(checked))}
              />
              {labels.feedbackDiagnostics}
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                id="fb-submit"
                type="button"
                variant="secondary"
                size="sm"
                disabled={fbBusy}
                onClick={() => {
                  const title = fbTitle.trim();
                  if (!title) {
                    document.getElementById("fb-title")?.focus();
                    return;
                  }
                  setFbBusy(true);
                  post({ type: "feedback", title, body: fbBody, includeDiagnostics: fbDiag });
                  setTimeout(() => setFbBusy(false), 8000);
                }}
              >
                {hasToken ? labels.feedbackSubmit : labels.feedbackBrowser}
              </Button>
              <Input
                id="fb-token"
                type="password"
                placeholder={labels.feedbackToken}
                value={fbToken}
                onChange={(e) => setFbToken(e.target.value)}
                className="min-w-30 flex-1"
              />
              <Button
                id="fb-token-save"
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted"
                onClick={() => {
                  if (fbToken.trim()) post({ type: "feedback-token", token: fbToken.trim() });
                }}
              >
                {labels.save}
              </Button>
              <Button
                id="fb-token-clear"
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted"
                onClick={() => post({ type: "feedback-token", token: "" })}
              >
                {labels.clear}
              </Button>
            </div>
            <p id="fb-hint" className="text-[11px] text-muted">
              {hasToken ? `${labels.feedbackHasToken} ` : ""}
              {labels.feedbackTokenHint}
            </p>
          </div>
        </TabsPanel>

        <TabsPanel value="about">
          <dl id="about-panel" className="grid gap-3 p-4 text-[12.5px]">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted">{labels.aboutVersion}</dt>
              <dd>
                <Badge variant="secondary">Evir {state.version}</Badge>
              </dd>
            </div>
            <Separator />
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted">{labels.aboutMarketplace}</dt>
              <dd>
                <a
                  href="https://marketplace.visualstudio.com/items?itemName=zZihan.evir"
                  className="text-accent underline-offset-2 hover:underline"
                >
                  zZihan.evir
                </a>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted">{labels.aboutRepo}</dt>
              <dd>
                <a
                  href="https://github.com/z-Zihan/Evir"
                  className="text-accent underline-offset-2 hover:underline"
                >
                  z-Zihan/Evir
                </a>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-muted">{labels.aboutDesktop}</dt>
              <dd>
                <a
                  href="https://github.com/z-Zihan/Evir/releases"
                  className="text-accent underline-offset-2 hover:underline"
                >
                  {labels.aboutDesktop}
                </a>
              </dd>
            </div>
            <Separator />
            <p className="text-[11.5px] leading-relaxed text-muted">{labels.aboutBody}</p>
          </dl>
        </TabsPanel>
      </Tabs>
    </DialogShell>
  );
}

export type DialogProps = ComponentProps<typeof ProviderDialog>;
