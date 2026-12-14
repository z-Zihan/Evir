/**
 * Open the model configuration for the active profile from a UI entry point (header link, model
 * picker "Manage…"). Goes through the same `open-config` path the host uses, so the provider
 * dialog reloads its form from the stored profile: edits abandoned with Cancel / ✕ / Esc
 * (including an invalid value that blocked Save) are not shown again and cannot ride along with
 * a later Save.
 */
export function openProviderConfig(): void {
  window.dispatchEvent(new CustomEvent("evir-host", { detail: { type: "open-config" } }));
}
