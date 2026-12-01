import { z } from "zod";
export const reasoningEffortSchema = z.enum(["off", "low", "medium", "high"]);
/**
 * A saved model profile. The extension keeps several (e.g. "fast", "deep", "local") and
 * switches between them from the toolbar; `reasoningEffort` / `temperature` are optional
 * per-request controls mapped to each protocol.
 */
export const providerProfileSchema = z.object({
    id: z.string().min(1).max(64),
    name: z.string().trim().min(1).max(40),
    protocolId: z.enum([
        "openai-chat-completions",
        "openai-compatible-chat",
        "openai-responses",
        "anthropic-messages",
        "gemini-generate-content",
        "ollama-native",
    ]),
    baseUrl: z.string().url(),
    modelId: z.string().trim().min(1).max(200),
    toolCalling: z.boolean(),
    reasoningEffort: reasoningEffortSchema.default("off"),
    temperature: z.number().min(0).max(2).optional(),
});
export const providerConfigSchema = providerProfileSchema;
/** Shape submitted by the settings dialog (no id yet when creating). */
export const providerDraftSchema = providerProfileSchema.omit({ id: true }).extend({
    id: z.string().min(1).max(64).optional(),
});
const configureMessageSchema = z.object({
    type: z.literal("configure"),
    config: providerDraftSchema,
    apiKey: z.string().max(4096),
});
export const webviewMessageSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("ready") }),
    configureMessageSchema,
    z.object({
        type: z.literal("test-provider"),
        config: providerDraftSchema,
        apiKey: z.string().max(4096),
    }),
    z.object({
        type: z.literal("send"),
        text: z.string().trim().min(1).max(100_000),
        mode: z.enum(["ask", "agent"]),
    }),
    z.object({ type: z.literal("stop") }),
    z.object({ type: z.literal("new-conversation") }),
    z.object({ type: z.literal("approve"), requestId: z.string().uuid() }),
    z.object({ type: z.literal("deny"), requestId: z.string().uuid() }),
    z.object({ type: z.literal("select-profile"), id: z.string().min(1).max(64) }),
    z.object({ type: z.literal("delete-profile"), id: z.string().min(1).max(64) }),
    z.object({ type: z.literal("reset-profiles") }),
    z.object({ type: z.literal("edit-profile"), id: z.string().min(1).max(64) }),
    z.object({
        type: z.literal("update-setting"),
        key: z.enum([
            "evir.defaultMode",
            "evir.language",
            "evir.sendKey",
            "evir.agent.maxSteps",
            "evir.agent.showActivity",
        ]),
        value: z.union([z.string(), z.number(), z.boolean()]),
    }),
    z.object({
        type: z.literal("feedback"),
        title: z.string().min(1).max(120),
        body: z.string().max(10_000),
        includeDiagnostics: z.boolean(),
    }),
    z.object({ type: z.literal("feedback-token"), token: z.string().max(4096) }),
    z.object({ type: z.literal("select-session"), id: z.string().min(1).max(64) }),
    z.object({ type: z.literal("new-session") }),
    z.object({
        type: z.literal("rename-session"),
        id: z.string().min(1).max(64),
        title: z.string().trim().max(120),
    }),
    z.object({ type: z.literal("delete-session"), id: z.string().min(1).max(64) }),
    z.object({ type: z.literal("set-mode"), mode: z.enum(["ask", "agent"]) }),
]);
