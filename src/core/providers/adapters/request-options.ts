import type { ProviderStreamOptions, ReasoningEffort } from "../stream-events";

/** Request-body fragments for the optional model controls. Each protocol maps them differently. */

export function openaiChatOptions(options?: ProviderStreamOptions): Record<string, unknown> {
  return {
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options?.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
  };
}

export function openaiResponsesOptions(options?: ProviderStreamOptions): Record<string, unknown> {
  return {
    ...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options?.reasoningEffort ? { reasoning: { effort: options.reasoningEffort } } : {}),
  };
}

const ANTHROPIC_BUDGET: Record<ReasoningEffort, number> = { low: 1024, medium: 4096, high: 16384 };

/** Anthropic: thinking requires temperature to be left at 1, so temperature is dropped when thinking is on. */
export function anthropicOptions(options?: ProviderStreamOptions): {
  body: Record<string, unknown>;
  maxTokens: number;
} {
  if (options?.reasoningEffort) {
    const budget = ANTHROPIC_BUDGET[options.reasoningEffort];
    return {
      body: { thinking: { type: "enabled", budget_tokens: budget } },
      maxTokens: Math.max(4096, budget + 4096),
    };
  }
  return {
    body: options?.temperature !== undefined ? { temperature: options.temperature } : {},
    maxTokens: 4096,
  };
}

const GEMINI_BUDGET: Record<ReasoningEffort, number> = { low: 1024, medium: 8192, high: 24576 };

export function geminiGenerationConfig(
  options?: ProviderStreamOptions,
): Record<string, unknown> | undefined {
  if (!options?.reasoningEffort && options?.temperature === undefined) {
    return undefined;
  }
  return {
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.reasoningEffort
      ? {
          thinkingConfig: {
            includeThoughts: false,
            thinkingBudget: GEMINI_BUDGET[options.reasoningEffort],
          },
        }
      : {}),
  };
}

/** Ollama ≥ 0.12: `think: { type: "level", level }`. */
export function ollamaOptions(options?: ProviderStreamOptions): Record<string, unknown> {
  return {
    ...(options?.temperature !== undefined
      ? { options: { temperature: options.temperature } }
      : {}),
    ...(options?.reasoningEffort
      ? { think: { type: "level", level: options.reasoningEffort } }
      : {}),
  };
}
