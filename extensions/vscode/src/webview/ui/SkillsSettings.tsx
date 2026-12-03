/**
 * Settings → Skills: every available skill (builtin from the Evir repo, project `.evir/skills/`,
 * user `~/.evir/skills/`) with its source and an enable toggle. Disabled skills are never routed.
 */
import { Badge } from "@/components/ui/badge";
import { Checkbox, Input } from "./primitives";
import { post, type State } from "../main";
import type { Strings } from "../../localization";
import { useState } from "react";

export function SkillsSettings({ state, labels }: { state: State; labels: Strings }) {
  const [query, setQuery] = useState("");
  const skills = state.skills ?? [];
  const enabledCount = skills.filter((s) => s.enabled).length;
  const needle = query.trim().toLowerCase();
  const shown = skills.filter(
    (s) =>
      !needle ||
      s.name.toLowerCase().includes(needle) ||
      s.description.toLowerCase().includes(needle) ||
      s.id.includes(needle),
  );
  const sourceLabel: Record<string, string> = {
    builtin: labels.skillSourceBuiltin,
    project: labels.skillSourceProject,
    user: labels.skillSourceUser,
  };

  return (
    <div id="skills-panel" className="grid gap-3 p-4">
      <p className="text-[11.5px] leading-relaxed text-muted">{labels.skillsIntro}</p>
      <div className="flex items-center gap-2">
        <Input
          id="skills-search"
          type="search"
          placeholder={labels.skillsSearch}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="flex-1"
        />
        <span id="skills-count" className="shrink-0 text-[11px] text-muted">
          {enabledCount}/{skills.length}
        </span>
      </div>
      <ul id="skills-list" className="grid max-h-80 gap-1.5 overflow-y-auto pr-1">
        {shown.map((skill) => (
          <li
            key={skill.id}
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface px-2.5 py-2"
          >
            <Checkbox
              id={`skill-toggle-${skill.id}`}
              className="mt-0.5"
              aria-label={skill.name}
              checked={skill.enabled}
              onCheckedChange={(checked) =>
                post({ type: "skill-toggle", id: skill.id, enabled: Boolean(checked) })
              }
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-medium">
                <span className="truncate">{skill.name}</span>
                <Badge variant="secondary">{sourceLabel[skill.source] ?? skill.source}</Badge>
              </div>
              <p className="line-clamp-2 text-[11px] text-muted">{skill.description}</p>
            </div>
          </li>
        ))}
        {shown.length === 0 && (
          <li className="px-1 py-3 text-[12px] text-muted">{labels.skillsNone}</li>
        )}
      </ul>
      <p className="text-[11px] text-muted">{labels.skillsProjectHint}</p>
    </div>
  );
}
