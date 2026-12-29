import type { Strings } from "../../localization";
import { IdleTimeoutField } from "./IdleTimeoutField";
import { Checkbox, Field, Input, Select } from "./primitives";
import type { ProviderForm } from "./provider-form";

const PROTOCOLS: Array<{ id: ProviderForm["protocolId"]; label: string }> = [
  { id: "openai-compatible-chat", label: "OpenAI-compatible Chat" },
  { id: "openai-chat-completions", label: "OpenAI Chat Completions" },
  { id: "openai-responses", label: "OpenAI Responses" },
  { id: "anthropic-messages", label: "Anthropic Messages" },
  { id: "gemini-generate-content", label: "Gemini GenerateContent" },
  { id: "ollama-native", label: "Ollama" },
];

interface FormFields {
  form: ProviderForm;
  setForm: (form: ProviderForm) => void;
  labels: Strings;
}

interface ProviderFieldsProps extends FormFields {
  apiKey: string;
  setApiKey: (value: string) => void;
}

export function ProviderFields(props: ProviderFieldsProps) {
  const { form, setForm, labels } = props;
  const fields = { form, setForm, labels };
  return (
    <>
      <ProfileFields {...fields} />
      <ConnectionFields {...props} />
      <GenerationFields {...fields} />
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
    </>
  );
}

function ConnectionFields({ form, setForm, labels, apiKey, setApiKey }: ProviderFieldsProps) {
  return (
    <>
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
    </>
  );
}

function ProfileFields({ form, setForm, labels }: FormFields) {
  return (
    <>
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
    </>
  );
}

function GenerationFields({ form, setForm, labels }: FormFields) {
  return (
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
  );
}
