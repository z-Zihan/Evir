/**
 * The composer's slash-command menu: opens while the draft is a single `/word`, filters by
 * prefix, and hides when nothing matches. Purely presentational — key handling lives in
 * ChatView (via `slashMenuKey`) so the textarea keeps focus; clicks run the item.
 * No `../main` (VS Code API) or path-alias imports, so it renders in node tests.
 */
import type { Strings } from "../../localization";
import {
  slashBlockedReason,
  slashCommandDescription,
  type SlashCommandId,
  type SlashContext,
} from "../../slash-commands";

export const SLASH_MENU_ID = "slash-menu";
export const slashOptionId = (id: SlashCommandId) => `slash-option-${id}`;

export function SlashMenu({
  items,
  selected,
  context,
  labels,
  onRun,
  onHover,
}: {
  items: SlashCommandId[];
  selected: number;
  context: SlashContext;
  labels: Strings;
  onRun: (id: SlashCommandId) => void;
  onHover: (index: number) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div
      id={SLASH_MENU_ID}
      role="listbox"
      aria-label={labels.slashMenu}
      className="absolute inset-x-0 bottom-full z-20 mb-1 overflow-hidden rounded-lg border border-border bg-surface py-1 shadow-md"
    >
      {items.map((id, index) => {
        const blocked = slashBlockedReason(id, context, labels);
        return (
          <div
            key={id}
            id={slashOptionId(id)}
            role="option"
            aria-selected={index === selected}
            aria-disabled={blocked ? true : undefined}
            data-command={id}
            title={blocked}
            // Keep focus in the textarea; the click itself runs the command.
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onHover(index)}
            onClick={() => onRun(id)}
            className={[
              "flex cursor-pointer items-baseline gap-2 px-3 py-1 text-[12px]",
              index === selected ? "bg-surface-hover" : "",
              blocked ? "opacity-60" : "",
            ].join(" ")}
          >
            <span className="font-medium text-foreground">/{id}</span>
            <span className="min-w-0 truncate text-muted">
              {blocked ?? slashCommandDescription(labels, id)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
