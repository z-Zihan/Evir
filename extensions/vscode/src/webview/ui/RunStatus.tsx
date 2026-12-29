import type { Strings } from "../../localization";
import { post } from "../host";
import type { LiveState } from "./live-state";
import { ActivityCards, ApprovalAlert } from "./Transcript";

interface RunStatusProps {
  live: LiveState;
  labels: Strings;
  showActivity: boolean;
  resolveApproval: (id: string) => void;
}

export function RunStatus({ live, labels, showActivity, resolveApproval }: RunStatusProps) {
  return (
    <>
      {live.activity.length > 0 && showActivity && <ActivityCards rows={live.activity} />}
      {live.approvals.map((approval) => (
        <ApprovalAlert
          key={approval.requestId}
          approval={approval}
          labels={labels}
          onDeny={() => {
            post({ type: "deny", requestId: approval.requestId });
            resolveApproval(approval.requestId);
          }}
          onApprove={() => {
            post({ type: "approve", requestId: approval.requestId });
            resolveApproval(approval.requestId);
          }}
        />
      ))}
      {live.status && (
        <p
          id="status"
          role="status"
          className={
            live.status.level === "error"
              ? "text-danger px-1 pb-1.5 text-[11px]"
              : "text-muted px-1 pb-1.5 text-[11px]"
          }
        >
          {live.status.text}
        </p>
      )}
    </>
  );
}
