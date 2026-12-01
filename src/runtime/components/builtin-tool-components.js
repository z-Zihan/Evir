import { z } from "zod";
import { LOCAL_FILE_TOOLS } from "../../core/tools/builtin/local-file-tools";
import { browserToolsForProvider } from "../../core/tools/builtin/browser-tools";
import { CANVAS_TOOLS } from "../../core/tools/builtin/canvas-tools";
import { KNOWLEDGE_TOOLS } from "../../core/tools/builtin/knowledge-tools";
import { COMPUTER_TOOLS } from "../../core/tools/builtin/computer-tools";
import { BACKGROUND_TASK_TOOLS } from "../../core/tools/builtin/background-task-tools";
import { readAgentBrowserProvider } from "../../features/browser/browser-provider";
const emptyConfigSchema = z.object({}).strict().optional();
function createBrowserToolComponent() {
    const definition = {
        manifest: {
            id: "evir.tools.browser-automation",
            version: "1.0.0",
            kind: "tool",
            targets: ["desktop"],
            provides: ["tools:browserAutomation"],
            requires: ["capability:browserAutomation"],
            defaultEnabled: true,
            trust: "builtin",
        },
        parseConfig(input) {
            emptyConfigSchema.parse(input);
            return null;
        },
        activate(context) {
            // EGO-2: advertise only the tools the active provider can execute.
            for (const tool of browserToolsForProvider(readAgentBrowserProvider())) {
                context.registerTool(tool);
            }
        },
    };
    return definition;
}
function createToolComponent(capability) {
    const tools = [
        ...LOCAL_FILE_TOOLS.filter((tool) => tool.requiredCapability === capability),
        ...(capability === "filesystem" ? CANVAS_TOOLS : []),
    ];
    const definition = {
        manifest: {
            id: `evir.tools.${capability}`,
            version: "1.0.0",
            kind: "tool",
            targets: ["desktop"],
            provides: [`tools:${capability}`],
            requires: [`capability:${capability}`],
            defaultEnabled: true,
            trust: "builtin",
        },
        parseConfig(input) {
            emptyConfigSchema.parse(input);
            return null;
        },
        activate(context) {
            for (const tool of tools)
                context.registerTool(tool);
        },
    };
    return definition;
}
function createKnowledgeToolComponent() {
    const definition = {
        manifest: {
            id: "evir.tools.knowledge",
            version: "1.0.0",
            kind: "tool",
            targets: ["web", "desktop"],
            provides: ["tools:knowledge"],
            requires: [],
            defaultEnabled: true,
            trust: "builtin",
        },
        parseConfig(input) {
            emptyConfigSchema.parse(input);
            return null;
        },
        activate(context) {
            for (const tool of KNOWLEDGE_TOOLS)
                context.registerTool(tool);
        },
    };
    return definition;
}
/**
 * Computer use is opt-in: synthetic desktop input is the highest-risk tool
 * family Evir ships, so the component starts disabled and only registers its
 * tools when the host passes a component configuration that enables it. It
 * also requires the `computerUse` capability, which only the desktop runtime
 * advertises.
 *
 * Users enable it via the component switches in Settings → Components
 * (CMP-1, #48), which persist the component configuration the runtime
 * reconciles against.
 */
function createComputerToolComponent() {
    const definition = {
        manifest: {
            id: "evir.tools.computer-use",
            version: "1.0.0",
            kind: "tool",
            targets: ["desktop"],
            provides: ["tools:computerUse"],
            requires: ["capability:computerUse"],
            defaultEnabled: false,
            trust: "builtin",
        },
        parseConfig(input) {
            emptyConfigSchema.parse(input);
            return null;
        },
        activate(context) {
            for (const tool of COMPUTER_TOOLS)
                context.registerTool(tool);
        },
    };
    return definition;
}
/**
 * Background tasks are opt-in for the same reason: an approved start keeps a
 * process running unattended (bounded by its timeout). The component starts
 * disabled and is turned on from Settings → Components; `backgroundTasks` is
 * a capability only the desktop runtime advertises.
 */
function createBackgroundTaskToolComponent() {
    const definition = {
        manifest: {
            id: "evir.tools.background-tasks",
            version: "1.0.0",
            kind: "tool",
            targets: ["desktop"],
            provides: ["tools:backgroundTasks"],
            requires: ["capability:backgroundTasks"],
            defaultEnabled: false,
            trust: "builtin",
        },
        parseConfig(input) {
            emptyConfigSchema.parse(input);
            return null;
        },
        activate(context) {
            for (const tool of BACKGROUND_TASK_TOOLS)
                context.registerTool(tool);
        },
    };
    return definition;
}
export const BUILTIN_TOOL_COMPONENTS = [
    createToolComponent("filesystem"),
    createToolComponent("terminal"),
    createToolComponent("git"),
    createBrowserToolComponent(),
    createKnowledgeToolComponent(),
    createComputerToolComponent(),
    createBackgroundTaskToolComponent(),
];
export function capabilityDependencies(capabilities) {
    return [...capabilities].map((capability) => `capability:${capability}`);
}
