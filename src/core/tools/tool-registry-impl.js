import { MODE_TOOL_RISK_LIMITS, } from "../providers/tool-registry";
const RISK_ORDER = {
    L0: 0,
    L1: 1,
    L2: 2,
    L3: 3,
    L4: 4,
};
export class ToolRegistryImpl {
    tools = new Map();
    register(tool) {
        if (this.tools.has(tool.id))
            throw new Error(`Tool already registered: ${tool.id}`);
        this.tools.set(tool.id, tool);
    }
    unregister(toolId) {
        this.tools.delete(toolId);
    }
    get(toolId) {
        return this.tools.get(toolId);
    }
    list() {
        return [...this.tools.values()];
    }
    listBySource(source) {
        return this.list().filter((tool) => tool.source === source);
    }
    listByRiskLevel(maxLevel) {
        const limit = RISK_ORDER[maxLevel];
        return this.list().filter((tool) => RISK_ORDER[tool.riskLevel] <= limit);
    }
    listForMode(mode) {
        return this.listByRiskLevel(MODE_TOOL_RISK_LIMITS[mode]);
    }
}
export function createToolRegistry() {
    return new ToolRegistryImpl();
}
export function riskLevelExceeds(level, maximum) {
    return RISK_ORDER[level] > RISK_ORDER[maximum];
}
