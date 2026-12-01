/**
 * The transcript: empty state, message rows, tool cards and approval cards.
 * Visual language follows the desktop app: a left role rail with the Evir mark for assistant
 * turns, right-aligned capsules for user turns, collapsible tool cards, alert-style approvals.
 * Everything is a shared component (ai-elements / shadcn) — no element-level CSS.
 */
import { ArrowUpRight, FileText, Lightbulb, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Message, MessageContent } from "@/components/ai";
import { MessageRail, MessageRoleMark } from "@/components/ai/glue";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/components/ui/utils";

import { Markdown } from "./Markdown";

import type { Strings } from "../../localization";
import type { ConversationMessage } from "../../types";

export type ActivityRow = {
  seq: number;
  kind: string;
  tool: string;
  risk?: string | undefined;
  approved?: boolean | undefined;
  reason?: string | undefined;
  /** Sub-agent delegation label (subagent-* events). */
  label?: string | undefined;
};

export type Approval = {
  requestId: string;
  title: string;
  detail: string;
  risk: "write" | "execute";
};

/** Suggestion cards for the empty state — icon + prompt, like the desktop's ChatEmptyState. */
const SUGGESTIONS: Array<{ icon: LucideIcon; pick: (labels: Strings) => string }> = [
  { icon: FileText, pick: (labels) => labels.exampleExplain },
  { icon: Lightbulb, pick: (labels) => labels.exampleTests },
];

export function EmptyState({
  labels,
  configured,
  onPick,
  onConfigure,
}: {
  labels: Strings;
  configured: boolean;
  onPick: (text: string) => void;
  onConfigure: () => void;
}) {
  return (
    <section
      id="empty"
      className="flex h-full flex-col items-center justify-center gap-5 px-4 py-8 text-center"
    >
      <div className="flex flex-col items-center gap-1.5">
        <span className="text-[11px] font-medium tracking-wide text-muted uppercase">
          {labels.startHere}
        </span>
        <h1 className="m-0 text-[17px] font-semibold tracking-tight text-foreground">
          {labels.emptyTitle}
        </h1>
        <p className="m-0 max-w-72 text-[12.5px] leading-relaxed text-muted">{labels.emptyBody}</p>
      </div>
      <div className="flex w-full max-w-80 flex-col gap-1.5">
        {SUGGESTIONS.map(({ icon: Icon, pick }) => {
          const text = pick(labels);
          return (
            <Button
              key={text}
              type="button"
              variant="outline"
              size="lg"
              className="group/sug h-auto w-full justify-start gap-2.5 rounded-xl px-3.5 py-2.5 text-left font-normal"
              onClick={() => onPick(text)}
            >
              <span
                className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface-hover text-muted"
                aria-hidden="true"
              >
                <Icon size={14} />
              </span>
              <span className="min-w-0 flex-1 truncate">{text}</span>
              <ArrowUpRight className="shrink-0 text-muted" size={14} aria-hidden="true" />
            </Button>
          );
        })}
      </div>
      <Button id="open-config" type="button" variant="link" size="sm" onClick={onConfigure}>
        {configured ? labels.manageModels : labels.configure}
      </Button>
    </section>
  );
}

/** One conversation turn. User turns are right-aligned capsules; assistant turns get the rail. */
export function MessageRow({
  message,
  labels,
  streaming,
}: {
  message: ConversationMessage;
  labels: Strings;
  streaming?: boolean;
}) {
  const isUser = message.role === "user";
  const isTool = message.role === "tool";
  const roleLabel = isUser
    ? labels.roleYou
    : isTool
      ? message.name || labels.roleTool
      : labels.roleEvir;
  return (
    <article
      id={message.id}
      className={cn("message-row py-1.5", isUser ? "flex justify-end" : "flex items-start gap-2")}
    >
      {!isUser && (
        <MessageRail>
          <MessageRoleMark>
            <span aria-hidden="true">E</span>
          </MessageRoleMark>
        </MessageRail>
      )}
      <Message
        from={isUser ? "user" : "assistant"}
        className={cn("gap-1", isUser ? "max-w-[85%]" : "max-w-full flex-1")}
      >
        <div className="flex h-5 items-center gap-2 text-[11px] text-muted">
          <span className="font-medium text-foreground/85">{roleLabel}</span>
          {streaming && (
            <span className="flex items-center gap-1.5 text-[11px] text-muted">
              <span className="size-1.5 animate-pulse rounded-full bg-success" aria-hidden="true" />
              {labels.thinking}
            </span>
          )}
        </div>
        <MessageContent
          className={cn(
            "[overflow-wrap:anywhere]",
            !isUser && "p-0",
            isTool &&
              "rounded-lg border border-border bg-surface-subtle px-3 py-2 font-mono text-[12px]",
          )}
        >
          {isUser || isTool ? (
            <span className="whitespace-pre-wrap text-[13px] leading-relaxed">
              {message.content}
            </span>
          ) : (
            <Markdown content={message.content} />
          )}
          {streaming && message.content.length === 0 && (
            <span className="inline-block h-3.5 w-[2px] animate-pulse bg-foreground align-text-bottom" />
          )}
        </MessageContent>
      </Message>
    </article>
  );
}

function activityStatus(row: ActivityRow): { label: string; icon: ReactNode } {
  switch (row.kind) {
    case "subagent-started":
      return {
        label: "running",
        icon: <span className="size-1.5 animate-pulse rounded-full bg-primary" />,
      };
    case "subagent-completed":
      return row.approved
        ? { label: "reported", icon: <span className="size-1.5 rounded-full bg-success" /> }
        : {
            label: "stopped",
            icon: <span className="size-1.5 rounded-full bg-muted-foreground" />,
          };
    case "tool-started":
      return {
        label: "running",
        icon: <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />,
      };
    case "approval-waiting":
      return {
        label: "awaiting approval",
        icon: <span className="size-1.5 rounded-full bg-warning" />,
      };
    case "approval-resolved":
      return row.approved
        ? { label: "approved", icon: <span className="size-1.5 rounded-full bg-primary" /> }
        : { label: "denied", icon: <span className="size-1.5 rounded-full bg-muted-foreground" /> };
    case "tool-completed":
      return { label: "done", icon: <span className="size-1.5 rounded-full bg-success" /> };
    case "tool-failed":
      return { label: "failed", icon: <span className="size-1.5 rounded-full bg-danger" /> };
    default:
      return {
        label: "checking",
        icon: <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />,
      };
  }
}

/** Tool calls of the current run as collapsible cards (ai-elements `Tool` look). */
export function ActivityCards({ rows }: { rows: ActivityRow[] }) {
  if (rows.length === 0) return null;
  const byTool = new Map<string, ActivityRow[]>();
  for (const row of rows) {
    // Sub-agent cards are keyed by their label so two delegations stay separate.
    const key = row.tool === "agent" && row.label ? `agent:${row.label}` : row.tool;
    const list = byTool.get(key) ?? [];
    list.push(row);
    byTool.set(key, list);
  }
  return (
    <section id="activity" aria-label="Agent activity" className="flex flex-col gap-1.5">
      {Array.from(byTool.entries()).map(([key, toolRows]) => {
        const isAgent = toolRows[0]?.tool === "agent";
        const tool = isAgent ? (toolRows[0]?.label ?? "sub-agent") : key;
        const status = activityStatus(toolRows.at(-1)!);
        return (
          <Collapsible
            key={tool}
            className="group rounded-lg border border-border bg-surface-subtle"
          >
            <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-[12px]">
              <Badge variant="secondary" className="gap-1 rounded-full text-[10px]">
                {status.icon}
                {status.label}
              </Badge>
              <span className="font-medium text-foreground">{tool}</span>
              {toolRows[0]?.risk && (
                <span className="border border-warning px-1 text-[10px] text-warning">
                  {toolRows[0].risk}
                </span>
              )}
              <span className="ml-auto text-muted transition-transform group-data-[panel-open]:rotate-90">
                ›
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent className="px-3 pb-2 text-[11.5px] text-muted">
              {toolRows.map((row) => (
                <div key={row.seq} className="flex items-baseline gap-1.5 py-0.5">
                  <span>{activityStatus(row).label}</span>
                  {row.reason && <span className="text-danger">{row.reason}</span>}
                </div>
              ))}
            </CollapsibleContent>
          </Collapsible>
        );
      })}
    </section>
  );
}

/** Approval request as an alert card (ai-elements `Confirmation` look). */
export function ApprovalAlert({
  approval,
  labels,
  onDeny,
  onApprove,
}: {
  approval: Approval;
  labels: Strings;
  onDeny: () => void;
  onApprove: () => void;
}) {
  return (
    <Alert className="approval mb-2 gap-2">
      <AlertTitle className="text-[12.5px]">
        {labels.approval}: {approval.title}
      </AlertTitle>
      <AlertDescription className="whitespace-pre-wrap text-[12px] [overflow-wrap:anywhere]">
        {approval.detail}
      </AlertDescription>
      {/* Alert lays its children out in a 2-column grid; the actions must sit in the content column. */}
      <div className="approval-actions col-start-2 flex justify-end gap-1.5">
        {/* Safe default: focus lands on Deny so Enter never approves by accident. */}
        <Button type="button" variant="ghost-destructive" size="sm" autoFocus onClick={onDeny}>
          {labels.deny}
        </Button>
        <Button type="button" variant="primary" size="sm" onClick={onApprove}>
          {labels.approve}
        </Button>
      </div>
    </Alert>
  );
}
