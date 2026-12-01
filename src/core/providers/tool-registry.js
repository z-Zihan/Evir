// Single source of truth for the full mode set — zod enums (e.g. checkpoints)
// derive from this tuple so a new mode cannot be added to the union alone.
export const INTERACTION_MODES = ["ask", "plan", "goal", "agent"];
// Modes whose execution path issues tool calls to the provider. Every special
// mode runs tools (plan = L1 read-only, agent/goal = full loop), so they all
// require a tool-calling model; text-only models are downgraded to ask by
// effectiveModeForModel before reaching the stream.
export const MODES_REQUIRING_TOOL_CALLING = ["plan", "goal", "agent"];
export function requiresToolCalling(mode) {
    return MODES_REQUIRING_TOOL_CALLING.includes(mode);
}
export const RISK_LEVELS = ["L0", "L1", "L2", "L3", "L4"];
export const TOOL_SOURCES = [
    "evir-local",
    "mcp-local",
    "mcp-remote",
    "provider-server",
];
export const MODE_TOOL_RISK_LIMITS = {
    ask: "L0",
    plan: "L1",
    goal: "L4",
    agent: "L4",
};
