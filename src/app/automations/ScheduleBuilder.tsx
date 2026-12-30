import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "../../components/ui";

type SchedulePresetKind = "interval" | "daily" | "weekdays" | "weekly" | "customCron";

interface ScheduleBuilderProps {
  value: string;
  onChange: (cronExpr: string) => void;
}

const CRON_DOW_MAP = [
  { labelKey: "automations.days.sun", cronDow: "0" },
  { labelKey: "automations.days.mon", cronDow: "1" },
  { labelKey: "automations.days.tue", cronDow: "2" },
  { labelKey: "automations.days.wed", cronDow: "3" },
  { labelKey: "automations.days.thu", cronDow: "4" },
  { labelKey: "automations.days.fri", cronDow: "5" },
  { labelKey: "automations.days.sat", cronDow: "6" },
] as const;

function inferPreset(cron: string): {
  kind: SchedulePresetKind;
  minutes: number;
  hour: number;
  minute: number;
  dow: string;
} {
  const trimmed = cron.trim();
  let m = /^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/.exec(trimmed);
  if (m) {
    return { kind: "interval", minutes: Math.max(1, Number(m[1])), hour: 9, minute: 0, dow: "1" };
  }
  m = /^(\d+)\s+(\d+)\s+\*\s+\*\s+\*$/.exec(trimmed);
  if (m) {
    return { kind: "daily", minutes: 60, hour: Number(m[2]), minute: Number(m[1]), dow: "1" };
  }
  m = /^(\d+)\s+(\d+)\s+\*\s+\*\s+1-5$/.exec(trimmed);
  if (m) {
    return { kind: "weekdays", minutes: 60, hour: Number(m[2]), minute: Number(m[1]), dow: "1" };
  }
  m = /^(\d+)\s+(\d+)\s+\*\s+\*\s+([0-6])$/.exec(trimmed);
  if (m) {
    return {
      kind: "weekly",
      minutes: 60,
      hour: Number(m[2]),
      minute: Number(m[1]),
      dow: m[3] ?? "1",
    };
  }
  return { kind: "customCron", minutes: 60, hour: 9, minute: 0, dow: "1" };
}

export function ScheduleBuilder({ value, onChange }: ScheduleBuilderProps) {
  const { t } = useTranslation();
  const initial = inferPreset(value);
  const [kind, setKind] = useState<SchedulePresetKind>(initial.kind);
  const [minutes, setMinutes] = useState(initial.minutes);
  const [hour, setHour] = useState(initial.hour);
  const [minute, setMinute] = useState(initial.minute);
  const [dow, setDow] = useState(initial.dow);
  const [custom, setCustom] = useState(value);

  useEffect(() => {
    setCustom(value);
  }, [value]);

  const emitPreset = (
    nextKind: SchedulePresetKind,
    nextMin: number,
    nextHour: number,
    nextMinute: number,
    nextDow: string,
    nextCustom: string,
  ) => {
    if (nextKind === "interval") {
      onChange(`*/${Math.max(1, nextMin)} * * * *`);
    } else if (nextKind === "daily") {
      onChange(`${nextMinute} ${nextHour} * * *`);
    } else if (nextKind === "weekdays") {
      onChange(`${nextMinute} ${nextHour} * * 1-5`);
    } else if (nextKind === "weekly") {
      onChange(`${nextMinute} ${nextHour} * * ${nextDow}`);
    } else {
      onChange(nextCustom);
    }
  };

  const timeValue = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface-subtle p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["interval", t("automations.fields.interval")],
            ["daily", t("automations.fields.daily")],
            ["weekdays", t("automations.fields.weekdays")],
            ["weekly", t("automations.fields.weekly")],
            ["customCron", t("automations.fields.customCron")],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              setKind(id);
              emitPreset(id, minutes, hour, minute, dow, custom);
            }}
            className={`cursor-pointer rounded-md border px-2 py-1 text-[11.5px] transition-colors ${
              kind === id
                ? "border-primary bg-primary/10 font-medium text-foreground"
                : "border-border bg-surface text-muted hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {kind === "interval" && (
        <label className="flex items-center gap-2 text-[12px] text-foreground">
          <span className="text-muted">{t("automations.fields.minutes")}</span>
          <Input
            type="number"
            min={1}
            max={10080}
            value={minutes}
            onChange={(e) => {
              const parsed = Math.max(1, Math.min(10080, Number(e.target.value) || 15));
              setMinutes(parsed);
              emitPreset("interval", parsed, hour, minute, dow, custom);
            }}
            className="h-8 w-24 text-[12px]"
          />
        </label>
      )}

      {(kind === "daily" || kind === "weekdays" || kind === "weekly") && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-foreground">
          <label className="flex items-center gap-1.5">
            <span className="text-muted">{t("automations.fields.time")}</span>
            <Input
              type="time"
              value={timeValue}
              onChange={(e) => {
                const [hStr, mStr] = e.target.value.split(":");
                const h = Number(hStr ?? 9);
                const m = Number(mStr ?? 0);
                setHour(h);
                setMinute(m);
                emitPreset(kind, minutes, h, m, dow, custom);
              }}
              className="h-8 w-32 text-[12px]"
            />
          </label>

          {kind === "weekly" && (
            <label className="flex items-center gap-1.5">
              <span className="text-muted">{t("automations.fields.dayOfWeek")}</span>
              <select
                value={dow}
                onChange={(e) => {
                  setDow(e.target.value);
                  emitPreset(kind, minutes, hour, minute, e.target.value, custom);
                }}
                className="h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-foreground"
              >
                {CRON_DOW_MAP.map((d) => (
                  <option key={d.cronDow} value={d.cronDow}>
                    {t(d.labelKey)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {kind === "customCron" && (
        <label className="flex flex-col gap-1 text-[12px]">
          <span className="text-muted">{t("automations.fields.cronExpr")}</span>
          <Input
            value={custom}
            onChange={(e) => {
              setCustom(e.target.value);
              emitPreset("customCron", minutes, hour, minute, dow, e.target.value);
            }}
            placeholder="0 9 * * 1-5"
            className="h-8 font-mono text-[12px]"
          />
        </label>
      )}

      <div className="font-mono text-[11px] text-muted">
        {t("automations.fields.cronPreview", { expr: value || "0 9 * * 1-5" })}
      </div>
    </div>
  );
}
