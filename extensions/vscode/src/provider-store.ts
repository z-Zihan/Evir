import type * as vscode from "vscode";
import { z } from "zod";
import type { ProviderDraftInput, ProviderProfile } from "./types";
import { providerProfileSchema } from "./types";

/**
 * Versioned profile store:
 *   globalState["evir.provider.profiles"] = { version: 2, activeId, profiles: ProviderProfile[] }
 *   secrets["evir.provider.apiKey.<profileId>"] = key
 * Legacy (≤ 0.1.x) single config lives in globalState["evir.provider.config"] + secrets["evir.provider.apiKey"]
 * and is migrated on first load.
 *
 * Durability: the raw value is kept under "evir.provider.raw". If it ever fails to parse
 * (schema evolution, manual edit), the store reports `loadError` instead of silently
 * presenting "not configured" — the UI shows the problem and the data stays recoverable.
 */
const PROFILES_KEY = "evir.provider.profiles";
const RAW_KEY = "evir.provider.raw";
const LEGACY_CONFIG_KEY = "evir.provider.config";
const LEGACY_SECRET_KEY = "evir.provider.apiKey";

const profilesFileSchema = z.object({
  version: z.literal(2),
  activeId: z.string().optional(),
  profiles: z.array(providerProfileSchema),
});

export const secretKeyFor = (profileId: string) => `evir.provider.apiKey.${profileId}`;

export class ProviderStore {
  private activeId: string | undefined;
  private profiles: ProviderProfile[];
  private loadError: string | undefined;
  private readonly readyPromise: Promise<void>;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.profiles = [];
    this.readyPromise = this.init().catch((error) => {
      this.loadError = error instanceof Error ? error.message : String(error);
    });
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  private async init(): Promise<void> {
    const raw = this.context.globalState.get<unknown>(PROFILES_KEY);
    if (raw !== undefined) {
      const parsed = profilesFileSchema.safeParse(raw);
      if (parsed.success) {
        this.profiles = parsed.data.profiles;
        this.activeId =
          parsed.data.activeId && this.has(parsed.data.activeId)
            ? parsed.data.activeId
            : this.profiles[0]?.id;
      } else {
        // Keep the raw blob for recovery; never overwrite it with an empty list.
        this.loadError =
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") ||
          "invalid profile data";
      }
      return;
    }
    await this.migrateLegacy();
  }

  private async migrateLegacy(): Promise<void> {
    const legacy = this.context.globalState.get<unknown>(LEGACY_CONFIG_KEY);
    if (legacy === undefined) {
      return;
    }
    const parsed = providerProfileSchema.safeParse({
      id: "default",
      name: "Default",
      reasoningEffort: "off",
      ...(typeof legacy === "object" && legacy ? legacy : {}),
    });
    if (!parsed.success) {
      this.loadError = parsed.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
      return;
    }
    this.profiles = [parsed.data];
    this.activeId = parsed.data.id;
    await this.context.globalState.update(PROFILES_KEY, {
      version: 2,
      activeId: this.activeId,
      profiles: this.profiles,
    });
    const legacyKey = await this.context.secrets.get(LEGACY_SECRET_KEY);
    if (legacyKey) {
      await this.context.secrets.store(secretKeyFor(parsed.data.id), legacyKey);
      await this.context.secrets.delete(LEGACY_SECRET_KEY);
    }
    await this.context.globalState.update(LEGACY_CONFIG_KEY, undefined);
  }

  getLoadError(): string | undefined {
    return this.loadError;
  }

  list(): readonly ProviderProfile[] {
    return this.profiles;
  }

  get activeProfileId(): string | undefined {
    return this.activeId ?? this.profiles[0]?.id;
  }

  get(id: string): ProviderProfile | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  getConfig(): ProviderProfile | undefined {
    return (this.activeProfileId && this.get(this.activeProfileId)) || undefined;
  }

  getApiKey(profileId?: string): Thenable<string | undefined> {
    const id = profileId ?? this.activeProfileId;
    return id ? this.context.secrets.get(secretKeyFor(id)) : Promise.resolve(undefined);
  }

  async selectProfile(id: string): Promise<void> {
    if (!this.has(id)) {
      return;
    }
    this.activeId = id;
    await this.persist();
  }

  /**
   * Creates a profile (draft without id) or updates the one with the same id. A blank `apiKey`
   * keeps the saved key; for a new profile copied from another one ("Save as new"), `keyFrom`
   * names that profile so a blank key field keeps ITS key instead of leaving the copy keyless.
   */
  async save(
    draft: ProviderDraftInput,
    apiKey: string,
    { keyFrom }: { keyFrom?: string | undefined } = {},
  ): Promise<ProviderProfile> {
    const id = draft.id && this.has(draft.id) ? draft.id : `p-${crypto.randomUUID().slice(0, 8)}`;
    const parsed = providerProfileSchema.safeParse({ ...draft, id });
    if (!parsed.success) {
      throw new Error(
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }
    const profile = parsed.data;
    const index = this.profiles.findIndex((p) => p.id === id);
    if (index >= 0) {
      this.profiles[index] = profile;
    } else {
      this.profiles.push(profile);
    }
    if (!this.activeId) {
      this.activeId = id;
    }
    if (apiKey.trim()) {
      await this.context.secrets.store(secretKeyFor(id), apiKey.trim());
    } else if (index < 0 && keyFrom && keyFrom !== id && this.has(keyFrom)) {
      const inherited = await this.context.secrets.get(secretKeyFor(keyFrom));
      if (inherited) await this.context.secrets.store(secretKeyFor(id), inherited);
    }
    await this.persist();
    return profile;
  }

  async deleteProfile(id: string): Promise<void> {
    this.profiles = this.profiles.filter((p) => p.id !== id);
    await this.context.secrets.delete(secretKeyFor(id));
    if (this.activeId === id) {
      this.activeId = this.profiles[0]?.id;
    }
    await this.persist();
  }

  /** Last resort for a corrupted store: removes every profile and key, keeps nothing back. */
  async reset(): Promise<void> {
    for (const p of this.profiles) await this.context.secrets.delete(secretKeyFor(p.id));
    this.profiles = [];
    this.activeId = undefined;
    this.loadError = undefined;
    await this.context.globalState.update(RAW_KEY, undefined);
    await this.context.globalState.update(PROFILES_KEY, { version: 2, profiles: [] });
  }

  private has(id: string): boolean {
    return this.profiles.some((p) => p.id === id);
  }

  private async persist(): Promise<void> {
    await this.context.globalState.update(RAW_KEY, this.context.globalState.get(PROFILES_KEY));
    await this.context.globalState.update(PROFILES_KEY, {
      version: 2,
      activeId: this.activeId,
      profiles: this.profiles,
    });
    this.loadError = undefined;
  }
}
