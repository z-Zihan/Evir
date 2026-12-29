import type { Strings } from "../../localization";
import type { WebviewMessage } from "../../types";
import { post, type State } from "../host";
import { Button, Checkbox, Field, Input, Select, Textarea } from "./primitives";
import { UsageTotalLine } from "./Usage";

type SettingChange = Extract<WebviewMessage, { type: "update-setting" }>;
type SettingsProps = { state: State; labels: Strings };

function update(key: SettingChange["key"], value: SettingChange["value"]): void {
  post({ type: "update-setting", key, value });
}

export function ConversationSettings({
  state,
  labels,
  onClose,
}: SettingsProps & { onClose: () => void }) {
  return (
    <form id="settings-form" className="grid gap-3 p-4" onSubmit={(e) => e.preventDefault()}>
      <ConversationDefaults state={state} labels={labels} />
      <AgentSettings state={state} labels={labels} />
      <AutoApprovalSettings state={state} labels={labels} />
      <UsageSettings state={state} labels={labels} />
      <div className="flex justify-end">
        <Button id="settings-done" type="button" variant="primary" size="sm" onClick={onClose}>
          {labels.done}
        </Button>
      </div>
    </form>
  );
}

function ConversationDefaults({ state, labels }: SettingsProps) {
  return (
    <>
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
    </>
  );
}

function AgentSettings({ state, labels }: SettingsProps) {
  return (
    <>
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
    </>
  );
}

function AutoApprovalSettings({ state, labels }: SettingsProps) {
  // A state may arrive without the newer settings fields (older host, partial push); never let
  // that blank the whole panel.
  const autoApprove = state.settings.autoApprove ?? {
    edits: false,
    safeCommands: false,
    allCommands: false,
  };
  return (
    <section className="mt-1 border-t border-border pt-3">
      <h2 className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
        {labels.autoApproveTitle}
      </h2>

      <p className="mb-2 text-[11px] text-muted">{labels.autoApproveHint}</p>
      <div className="grid gap-2">
        <ApprovalOption
          id="setting-auto-approve-edits"
          label={labels.autoApproveEdits}
          hint={labels.autoApproveEditsHint}
          checked={autoApprove.edits}
          setting="evir.autoApprove.edits"
        />
        <ApprovalOption
          id="setting-auto-approve-safe"
          label={labels.autoApproveSafe}
          hint={labels.autoApproveSafeHint}
          checked={autoApprove.safeCommands}
          setting="evir.autoApprove.safeCommands"
        />
        <ApprovalOption
          id="setting-auto-approve-all"
          label={labels.autoApproveAll}
          hint={labels.autoApproveAllHint}
          checked={autoApprove.allCommands}
          setting="evir.autoApprove.allCommands"
        />
      </div>
    </section>
  );
}

function ApprovalOption({
  id,
  label,
  hint,
  checked,
  setting,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  setting: SettingChange["key"];
}) {
  return (
    <label className="flex items-start gap-2 text-[12.5px]">
      <Checkbox
        id={id}
        className="mt-0.5"
        aria-label={label}
        checked={checked}
        onCheckedChange={(value) => update(setting, Boolean(value))}
      />
      <span>
        {label}
        <span className="block text-[11px] text-muted">{hint}</span>
      </span>
    </label>
  );
}

function UsageSettings({ state, labels }: SettingsProps) {
  return (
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
  );
}
