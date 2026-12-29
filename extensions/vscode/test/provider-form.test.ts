import { describe, expect, it } from "vitest";

import type { ProviderConfig } from "../src/types";
import { draftFrom, formFrom } from "../src/webview/ui/provider-form";

const profile: ProviderConfig = {
  id: "local",
  name: "Local",
  protocolId: "ollama-native",
  baseUrl: "http://127.0.0.1:11434",
  modelId: "model",
  reasoningEffort: "high",
  toolCalling: true,
};

describe("provider form", () => {
  it("starts a new profile with empty numeric fields and no saved id", () => {
    const form = formFrom(undefined);
    expect(form).toStrictEqual({
      id: undefined,
      name: "",
      protocolId: "openai-compatible-chat",
      baseUrl: "https://api.openai.com/v1",
      modelId: "",
      reasoningEffort: "off",
      temperature: "",
      idleTimeout: "",
      toolCalling: false,
    });
    expect(draftFrom(form, false)).not.toHaveProperty("id");
  });

  it("round-trips an explicit zero temperature and an explicit timeout", () => {
    const saved = { ...profile, temperature: 0, idleTimeoutSeconds: 30 };
    const form = formFrom(saved);
    expect(form).toMatchObject({ temperature: "0", idleTimeout: "30" });
    expect(draftFrom(form, false)).toStrictEqual(saved);
  });

  it("omits a copied profile's id without changing the editable original", () => {
    const form = formFrom(profile);
    const copy = draftFrom(form, true);
    expect(copy).not.toHaveProperty("id");
    expect({ ...copy, id: profile.id }).toStrictEqual(profile);
    expect(draftFrom(form, false)).toStrictEqual(profile);
  });

  it("trims the display name and falls back to the model, then Model", () => {
    const form = { ...formFrom(profile), name: "  ", modelId: "  custom  " };
    expect(draftFrom({ ...form, name: "  Chosen " }, false).name).toBe("Chosen");
    expect(draftFrom(form, false)).toMatchObject({ name: "custom", modelId: "  custom  " });
    expect(draftFrom({ ...form, modelId: " " }, false).name).toBe("Model");
  });

  it("drops malformed numeric fields independently", () => {
    const form = formFrom(profile);
    expect(draftFrom({ ...form, temperature: "bad", idleTimeout: " 5 " }, false)).toStrictEqual({
      ...profile,
      idleTimeoutSeconds: 5,
    });
    expect(draftFrom({ ...form, temperature: "0.5", idleTimeout: "5.5" }, false)).toStrictEqual({
      ...profile,
      temperature: 0.5,
    });
  });
});
