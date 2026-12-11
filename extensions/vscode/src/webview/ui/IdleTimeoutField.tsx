/**
 * "Idle timeout (seconds)" field of the provider dialog. Blank = default (30 s). An out-of-range
 * or non-integer value marks the input invalid via setCustomValidity, so the dialog's
 * `reportValidity()` blocks Save (and Test) and the browser shows the message on the field.
 */
import type { Strings } from "../../localization";
import { parseIdleTimeoutInput } from "../../idle-timeout";
import { Field, Input } from "./primitives";

export function IdleTimeoutField({
  value,
  onChange,
  labels,
}: {
  value: string;
  onChange: (value: string) => void;
  labels: Strings;
}) {
  const invalid = !parseIdleTimeoutInput(value).ok;
  return (
    <Field caption={labels.idleTimeout} htmlFor="idle-timeout">
      <Input
        id="idle-timeout"
        inputMode="numeric"
        autoComplete="off"
        placeholder={labels.idleTimeoutPlaceholder}
        aria-describedby="idle-timeout-hint"
        aria-invalid={invalid || undefined}
        ref={(el) => el?.setCustomValidity(invalid ? labels.idleTimeoutInvalid : "")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p
        id="idle-timeout-hint"
        className={invalid ? "text-[11px] text-danger" : "text-[11px] text-muted"}
      >
        {invalid ? labels.idleTimeoutInvalid : labels.idleTimeoutHint}
      </p>
    </Field>
  );
}
