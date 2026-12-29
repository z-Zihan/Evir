import { Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import type { Strings } from "../../localization";
import type { ProviderConfig } from "../../types";
import { post, type State } from "../host";
import { DialogShell, openDialog } from "./DialogShell";
import { ProviderFields } from "./ProviderFields";
import { Button, TwoStepDelete } from "./primitives";
import { draftFrom, formFrom, type ProviderForm } from "./provider-form";

function useProviderHost(
  state: State,
  setForm: (form: ProviderForm) => void,
  setApiKey: (value: string) => void,
  setDismissed: (dismissed: boolean) => void,
) {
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
  }, [state.config, state.profiles, state.activeProfileId, setForm, setApiKey, setDismissed]);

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
}

function useFirstRun(state: State, dismissed: boolean, setForm: (form: ProviderForm) => void) {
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
    setForm,
  ]);
}

function useProviderEditor(state: State) {
  const [form, setForm] = useState<ProviderForm>(formFrom(undefined));
  const [apiKey, setApiKey] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useProviderHost(state, setForm, setApiKey, setDismissed);
  useFirstRun(state, dismissed, setForm);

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

  const close = useProviderClose(setDismissed);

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

  const test = () => {
    if (formRef.current?.reportValidity())
      post({ type: "test-provider", config: draftFrom(form, false), apiKey });
  };
  return { fields: { form, setForm, apiKey, setApiKey }, formRef, submit, test, pick, close };
}

function useProviderClose(setDismissed: (dismissed: boolean) => void) {
  const dialogEl = () => document.getElementById("provider-dialog") as HTMLDialogElement | null;
  const close = () => dialogEl()?.close();
  // Any close path (✕, Esc, programmatic) marks it dismissed so a state refresh does not reopen it.
  useEffect(() => {
    const el = dialogEl();
    if (!el) return;
    const onClose = () => setDismissed(true);
    el.addEventListener("close", onClose);
    return () => el.removeEventListener("close", onClose);
  }, [setDismissed]);
  return close;
}

export function ProviderDialog({ state, labels }: { state: State; labels: Strings }) {
  const { fields, formRef, submit, test, pick, close } = useProviderEditor(state);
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
          <ProfileChips state={state} labels={labels} form={fields.form} pick={pick} />
        )}
        <ProviderFields labels={labels} {...fields} />
        <ProviderActions
          labels={labels}
          form={fields.form}
          submit={submit}
          close={close}
          test={test}
        />
      </form>
    </DialogShell>
  );
}

interface ProfileChipsProps {
  state: State;
  labels: Strings;
  form: ProviderForm;
  pick: (profile: ProviderConfig | undefined) => void;
}

function ProfileChips({ state, labels, form, pick }: ProfileChipsProps) {
  const editFromList = (id: string) => {
    // The list only carries {id, name, modelId, protocolId}; the active one is in state.config,
    // anything else has to be requested from the host (it replies with open-config{editId}).
    const full = state.config?.id === id ? state.config : undefined;
    if (full) pick(full);
    else post({ type: "edit-profile", id });
  };

  return (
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
  );
}

interface ProviderActionsProps {
  labels: Strings;
  form: ProviderForm;
  submit: (saveAsNew: boolean) => void;
  close: () => void;
  test: () => void;
}

function ProviderActions({ labels, form, submit, close, test }: ProviderActionsProps) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
      <Button
        id="test-provider"
        type="button"
        variant="ghost"
        size="sm"
        className="mr-auto text-muted"
        onClick={test}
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
  );
}
