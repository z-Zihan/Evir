/**
 * Auto-approve policy — which tool calls run without the approval card, decided per call.
 *
 * Modelled on what mature agent extensions expose (Cline's Auto Approve: read project files /
 * edit project files / execute safe commands / execute all commands / browser / MCP), restricted
 * to what this extension can do. Stored in VS Code settings (`evir.autoApprove.*`) so it is a
 * global default; the per-conversation "ask each time / auto-write / read-only" select is a
 * preset that writes these switches.
 *
 * Command risk comes from the shared classifier (src/core/security/command-risk.ts): L1 = safe
 * (npm test, git status, ls), L3 = workspace-changing, L4 = publishing / sudo / inline code.
 */
import type { PermissionLevel } from "./types";

export interface AutoApprovePolicy {
  /** write_file / apply_patch / create_directory / snapshots */
  edits: boolean;
  /** run_command classified L1 (npm test, git status, ls …) */
  safeCommands: boolean;
  /** run_command classified L3/L4 (npm publish, sudo, rm -rf …). Implies safeCommands. */
  allCommands: boolean;
}

export const DEFAULT_AUTO_APPROVE: AutoApprovePolicy = {
  edits: false,
  safeCommands: false,
  allCommands: false,
};

/** Reads never ask, so they are not part of the policy. */
export type AutoApproveKind = "edit" | "safe-command" | "risky-command";

/** Presets behind the composer's permission select. */
export function policyForLevel(level: PermissionLevel): AutoApprovePolicy {
  switch (level) {
    case "read-only":
      return { edits: false, safeCommands: false, allCommands: false };
    case "auto-write":
      return { edits: true, safeCommands: false, allCommands: false };
    case "ask-each":
    default:
      return { edits: false, safeCommands: false, allCommands: false };
  }
}

/** Which level best describes a policy (for the select's displayed value). */
export function autoApproves(policy: AutoApprovePolicy, kind: AutoApproveKind): boolean {
  switch (kind) {
    case "edit":
      return policy.edits;
    case "safe-command":
      return policy.safeCommands || policy.allCommands;
    case "risky-command":
      return policy.allCommands;
  }
}

/** Merge switches from settings over the defaults (ignores unknown keys and non-booleans). */
export function parseAutoApprove(raw: Record<string, unknown> | undefined): AutoApprovePolicy {
  const out = { ...DEFAULT_AUTO_APPROVE };
  if (!raw) return out;
  for (const key of ["edits", "safeCommands", "allCommands"] as const) {
    const value = raw[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}
