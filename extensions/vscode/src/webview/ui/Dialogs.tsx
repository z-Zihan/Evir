/**
 * The three dialogs (provider profiles, conversation history, settings). They stay native
 * <dialog> elements — VS Code users expect the modal focus trap, and the QA harness relies on the
 * ids — but their contents are React so the forms share the shadcn primitives with the rest.
 */
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

import type { Strings } from "../../localization";
import type { ProviderDraft, ProviderConfig } from "../../types";
import { post, type State } from "../main";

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
        <button
          id={closeId}
          type="button"
          aria-label="Close"
          title="Close"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

const inputClass =
  "h-7 w-full rounded-md border border-border bg-surface px-2 text-[12.5px] text-foreground outline-none placeholder:text-muted focus:border-border-strong";
const labelClass = "grid gap-1";

// ---------- Provider profiles ----------

interface ProviderForm {
  id?: string | undefined;
  name: string;
  protocolId: ProviderConfig["protocolId"];
  baseUrl: string;
  modelId: string;
  reasoningEffort: "off" | "low" | "medium" | "high";
  temperature: string;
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
    toolCalling: Boolean(profile?.toolCalling),
  };
}

function draftFrom(form: ProviderForm, saveAsNew: boolean): ProviderDraft {
  const id = saveAsNew ? undefined : form.id;
  const temperature = Number(form.temperature);
  return {
    ...(id ? { id } : {}),
    name: form.name.trim() || form.modelId.trim() || "Model",
    protocolId: form.protocolId,
    baseUrl: form.baseUrl,
    modelId: form.modelId,
    reasoningEffort: form.reasoningEffort,
    ...(form.temperature !== "" && !Number.isNaN(temperature) ? { temperature } : {}),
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
    post({ type: "configure", config: draftFrom(form, saveAsNew), apiKey });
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
              <span
                key={profile.id}
                className={
                  "inline-flex items-center gap-1.5 rounded-full border py-0.5 pl-2.5 pr-1 text-[12px]" +
                  (profile.id === form.id ? " border-border-strong" : " border-border")
                }
              >
                <span>
                  {profile.name}
                  {profile.id === state.activeProfileId ? ` (${labels.activeProfile})` : ""}
                </span>
                <button
                  type="button"
                  title={labels.configure}
                  onClick={() => editFromList(profile.id)}
                  className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-foreground"
                >
                  <Pencil className="size-3" />
                </button>
                <TwoStepDelete
                  title={labels.deleteProfile}
                  onConfirm={() => {
                    post({ type: "delete-profile", id: profile.id });
                    pick(undefined);
                  }}
                />
              </span>
            ))}
          </div>
        )}
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.profileName}</span>
          <input
            id="profile-name"
            required
            maxLength={40}
            autoComplete="off"
            placeholder={labels.profileNamePlaceholder}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className={inputClass}
          />
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.protocol}</span>
          <select
            id="protocol"
            value={form.protocolId}
            onChange={(e) =>
              setForm({ ...form, protocolId: e.target.value as ProviderForm["protocolId"] })
            }
            className={inputClass}
          >
            {PROTOCOLS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.baseUrl}</span>
          <input
            id="base-url"
            type="url"
            required
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            className={inputClass}
          />
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.model}</span>
          <input
            id="model-input"
            required
            autoComplete="off"
            value={form.modelId}
            onChange={(e) => setForm({ ...form, modelId: e.target.value })}
            className={inputClass}
          />
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.apiKey}</span>
          <input
            id="api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            className={inputClass}
          />
        </label>
        <p className="-mt-1 text-[11px] text-muted">{labels.apiKeyHint}</p>
        <div className="grid grid-cols-2 gap-2.5">
          <label className={labelClass}>
            <span className="text-[12px] text-muted">{labels.reasoning}</span>
            <select
              id="reasoning"
              value={form.reasoningEffort}
              onChange={(e) =>
                setForm({
                  ...form,
                  reasoningEffort: e.target.value as ProviderForm["reasoningEffort"],
                })
              }
              className={inputClass}
            >
              <option value="off">{labels.reasoningOff}</option>
              <option value="low">{labels.reasoningLow}</option>
              <option value="medium">{labels.reasoningMedium}</option>
              <option value="high">{labels.reasoningHigh}</option>
            </select>
          </label>
          <label className={labelClass}>
            <span className="text-[12px] text-muted">{labels.temperature}</span>
            <input
              id="temperature"
              type="number"
              min="0"
              max="2"
              step="0.1"
              placeholder="—"
              value={form.temperature}
              onChange={(e) => setForm({ ...form, temperature: e.target.value })}
              className={inputClass}
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-[12.5px]">
          <input
            id="tool-calling"
            type="checkbox"
            checked={form.toolCalling}
            onChange={(e) => setForm({ ...form, toolCalling: e.target.checked })}
            className="accent-primary"
          />
          {labels.toolCalling}
        </label>
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          <button
            id="test-provider"
            type="button"
            onClick={() => {
              if (formRef.current?.reportValidity())
                post({ type: "test-provider", config: draftFrom(form, false), apiKey });
            }}
            className="mr-auto text-[12px] text-muted hover:text-foreground"
          >
            {labels.test}
          </button>
          {form.id && (
            <button
              id="save-as-new"
              type="button"
              onClick={() => submit(true)}
              className="h-7 rounded-md border border-border bg-surface px-2.5 text-[11.5px] font-semibold hover:bg-surface-hover"
            >
              {labels.saveAsNew}
            </button>
          )}
          <button
            id="cancel-config"
            type="button"
            onClick={close}
            className="h-7 rounded-md border border-border bg-surface px-2.5 text-[11.5px] font-semibold hover:bg-surface-hover"
          >
            {labels.cancel}
          </button>
          <button
            type="submit"
            className="h-7 rounded-md bg-primary px-2.5 text-[11.5px] font-semibold text-primary-fg hover:bg-primary-hover"
          >
            {labels.save}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

/** Click once to arm, click again within 2.5 s to confirm (same as the HTML version). */
function TwoStepDelete({ title, onConfirm }: { title: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 2500);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      type="button"
      title={title}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
      className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-foreground"
    >
      {armed ? "?" : <Trash2 className="size-3" />}
    </button>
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
        <button
          id="sessions-new"
          type="button"
          onClick={() => {
            post({ type: "new-session" });
            dialog()?.close();
          }}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2.5 text-[12px] font-medium hover:bg-surface-hover"
        >
          <Plus className="size-3.5" />
          {labels.newConversation}
        </button>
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
              </div>
            </div>
            <div
              className="flex gap-0.5"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <SessionRename session={session} labels={labels} />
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
      <button
        type="button"
        title={labels.renameConversation}
        onClick={() => {
          setValue(session.title);
          setEditing(true);
        }}
        className="rounded p-0.5 text-muted hover:bg-surface-hover hover:text-foreground"
      >
        <Pencil className="size-3" />
      </button>
    );
  }
  return (
    <input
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
      className="h-6 w-28 rounded border border-border bg-surface px-1 text-[12px] outline-none"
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

  return (
    <DialogShell
      id="settings-dialog"
      closeId="close-settings"
      titleId="settings-title"
      title={labels.settingsTitle}
      onClose={() => dialog()?.close()}
      wide
    >
      <form id="settings-form" className="grid gap-2.5 p-4" onSubmit={(e) => e.preventDefault()}>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.defaultMode}</span>
          <select
            id="setting-default-mode"
            value={state.settings.defaultMode}
            onChange={(e) => update("evir.defaultMode", e.target.value)}
            className={inputClass}
          >
            <option value="ask">{labels.ask}</option>
            <option value="agent">{labels.agent}</option>
          </select>
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.languageLabel}</span>
          <select
            id="setting-language"
            value={state.settings.language}
            onChange={(e) => update("evir.language", e.target.value)}
            className={inputClass}
          >
            <option value="auto">{labels.languageAuto}</option>
            <option value="en">English</option>
            <option value="zh">中文</option>
          </select>
        </label>
        <label className={labelClass}>
          <span className="text-[12px] text-muted">{labels.sendKey}</span>
          <select
            id="setting-send-key"
            value={state.settings.sendKey}
            onChange={(e) => update("evir.sendKey", e.target.value)}
            className={inputClass}
          >
            <option value="mod+enter">{labels.sendKeyMod}</option>
            <option value="enter">{labels.sendKeyEnter}</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2.5">
          <label className={labelClass}>
            <span className="text-[12px] text-muted">{labels.maxSteps}</span>
            <input
              id="setting-max-steps"
              type="number"
              min="1"
              max="50"
              step="1"
              value={state.settings.maxSteps}
              onChange={(e) => update("evir.agent.maxSteps", Number(e.target.value) || 10)}
              className={inputClass}
            />
          </label>
          <label className="flex items-center gap-2 self-end pb-1 text-[12.5px]">
            <input
              id="setting-show-activity"
              type="checkbox"
              checked={state.settings.showActivity}
              onChange={(e) => update("evir.agent.showActivity", e.target.checked)}
              className="accent-primary"
            />
            {labels.showActivity}
          </label>
        </div>
        <div className="mt-1 border-t border-border pt-3">
          <h2 className="mb-2 text-[11px] font-semibold tracking-wide text-muted uppercase">
            {labels.feedback}
          </h2>
          <div className="grid gap-1.5">
            <input
              id="fb-title"
              type="text"
              maxLength={120}
              placeholder={labels.feedbackTitlePlaceholder}
              value={fbTitle}
              onChange={(e) => setFbTitle(e.target.value)}
              className={inputClass}
            />
            <textarea
              id="fb-body"
              rows={4}
              placeholder={labels.feedbackBodyPlaceholder}
              value={fbBody}
              onChange={(e) => setFbBody(e.target.value)}
              className="w-full rounded-md border border-border bg-surface p-2 text-[12.5px] outline-none placeholder:text-muted focus:border-border-strong"
            />
            <label className="flex items-center gap-2 text-[12.5px]">
              <input
                id="fb-diag"
                type="checkbox"
                checked={fbDiag}
                onChange={(e) => setFbDiag(e.target.checked)}
                className="accent-primary"
              />
              {labels.feedbackDiagnostics}
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                id="fb-submit"
                type="button"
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
                className="h-7 rounded-md border border-border bg-surface px-2.5 text-[11.5px] font-semibold hover:bg-surface-hover disabled:opacity-50"
              >
                {hasToken ? labels.feedbackSubmit : labels.feedbackBrowser}
              </button>
              <input
                id="fb-token"
                type="password"
                placeholder={labels.feedbackToken}
                value={fbToken}
                onChange={(e) => setFbToken(e.target.value)}
                className={inputClass + " min-w-30 flex-1"}
              />
              <button
                id="fb-token-save"
                type="button"
                onClick={() => {
                  if (fbToken.trim()) post({ type: "feedback-token", token: fbToken.trim() });
                }}
                className="text-[12px] text-muted hover:text-foreground"
              >
                {labels.save}
              </button>
              <button
                id="fb-token-clear"
                type="button"
                onClick={() => post({ type: "feedback-token", token: "" })}
                className="text-[12px] text-muted hover:text-foreground"
              >
                {labels.clear}
              </button>
            </div>
            <p id="fb-hint" className="text-[11px] text-muted">
              {hasToken ? `${labels.feedbackHasToken} ` : ""}
              {labels.feedbackTokenHint}
            </p>
          </div>
        </div>
        <div className="flex justify-end">
          <button
            id="settings-done"
            type="button"
            onClick={() => dialog()?.close()}
            className="h-7 rounded-md bg-primary px-2.5 text-[11.5px] font-semibold text-primary-fg hover:bg-primary-hover"
          >
            {labels.done}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

export type DialogProps = ComponentProps<typeof ProviderDialog>;
