// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ProviderConfig } from "../src/types";
import { mountWebview } from "./mount-webview";

it("reloads the active profile on reopen and copies only the selected profile with a blank key", async () => {
  const { receive, posted } = await mountWebview();
  const active: ProviderConfig = {
    id: "a",
    name: "Active",
    modelId: "first",
    protocolId: "openai-compatible-chat",
    baseUrl: "https://example.invalid/v1",
    reasoningEffort: "off",
    toolCalling: false,
  };
  const other = { ...active, id: "b", name: "Other", modelId: "second" };
  receive({
    type: "state",
    configured: true,
    hasApiKey: true,
    activeProfileId: active.id,
    config: active,
    profiles: [active, other],
  });

  // jsdom lacks the native dialog methods.
  const dialog = document.querySelector<HTMLDialogElement>("#provider-dialog")!;
  const showModal = vi.fn(() => {
    dialog.open = true;
  });
  dialog.showModal = showModal;
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  };
  const model = document.querySelector<HTMLInputElement>("#model-input")!;
  const key = document.querySelector<HTMLInputElement>("#api-key")!;
  fireEvent.click(document.getElementById("open-config")!);
  fireEvent.change(model, { target: { value: "abandoned" } });
  fireEvent.change(key, { target: { value: "draft" } });
  fireEvent.click(document.getElementById("cancel-config")!);
  receive({ type: "open-config" });
  expect(showModal).toHaveBeenCalledTimes(2);
  expect(model.value).toBe(active.modelId);
  expect(key.value).toBe("");

  fireEvent.change(key, { target: { value: "draft" } });
  receive({ type: "open-config", editId: other.id, profile: other });
  expect(model.value).toBe(other.modelId);
  expect(key.value).toBe("");
  fireEvent.click(document.getElementById("save-as-new")!);
  const copy = posted.find((message) => message.type === "configure");
  expect(copy).toMatchObject({ config: { modelId: other.modelId }, apiKey: "", keyFrom: other.id });
  expect(copy?.config).not.toHaveProperty("id");

  receive({ type: "open-config", editId: "missing" });
  expect(model.value).toBe("");
  expect(document.getElementById("save-as-new")).toBeNull();
});
