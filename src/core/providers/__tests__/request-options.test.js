import { describe, expect, it } from "vitest";
import { anthropicOptions, geminiGenerationConfig, ollamaOptions, openaiChatOptions, openaiResponsesOptions, } from "../adapters/request-options";
describe("provider stream options → protocol request bodies", () => {
    it("adds nothing when no options are given", () => {
        expect(openaiChatOptions(undefined)).toEqual({});
        expect(openaiResponsesOptions()).toEqual({});
        expect(anthropicOptions(undefined)).toEqual({ body: {}, maxTokens: 4096 });
        expect(geminiGenerationConfig(undefined)).toBeUndefined();
        expect(ollamaOptions(undefined)).toEqual({});
    });
    it("maps reasoning effort and temperature per protocol", () => {
        const options = { reasoningEffort: "high", temperature: 0.2 };
        expect(openaiChatOptions(options)).toEqual({ temperature: 0.2, reasoning_effort: "high" });
        expect(openaiResponsesOptions(options)).toEqual({
            temperature: 0.2,
            reasoning: { effort: "high" },
        });
        expect(anthropicOptions(options)).toEqual({
            body: { thinking: { type: "enabled", budget_tokens: 16384 } },
            maxTokens: 20480,
        });
        expect(geminiGenerationConfig(options)).toEqual({
            temperature: 0.2,
            thinkingConfig: { includeThoughts: false, thinkingBudget: 24576 },
        });
        expect(ollamaOptions(options)).toEqual({
            options: { temperature: 0.2 },
            think: { type: "level", level: "high" },
        });
    });
    it("drops temperature for Anthropic when thinking is on and keeps it otherwise", () => {
        expect(anthropicOptions({ reasoningEffort: "low", temperature: 0.3 }).body).not.toHaveProperty("temperature");
        expect(anthropicOptions({ temperature: 0.3 })).toEqual({
            body: { temperature: 0.3 },
            maxTokens: 4096,
        });
    });
    it("uses escalating thinking budgets", () => {
        expect(anthropicOptions({ reasoningEffort: "low" }).maxTokens).toBeLessThan(anthropicOptions({ reasoningEffort: "medium" }).maxTokens);
        expect(geminiGenerationConfig({ reasoningEffort: "low" })).toEqual({
            thinkingConfig: { includeThoughts: false, thinkingBudget: 1024 },
        });
    });
});
