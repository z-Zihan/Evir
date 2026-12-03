import type * as vscode from "vscode";
import { z } from "zod";
import type { ConversationMessage, ConversationMode, PermissionLevel } from "./types";

/**
 * Multi-session conversation store (workspaceState):
 *   evir.conversations = { version: 2, activeId, sessions: Session[] }
 * Each session keeps its own messages, mode and the model profile it was used with.
 * The pre-0.3 single conversation (evir.conversation.messages) migrates into a "default" session.
 */
const SESSIONS_KEY = "evir.conversations";
const LEGACY_KEY = "evir.conversation.messages";

export const MAX_SESSIONS = 50;
export const MAX_MESSAGES = 100;

const messageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string(),
  createdAt: z.number(),
  toolCallId: z.string().optional(),
  name: z.string().optional(),
});

export const sessionSchema = z.object({
  id: z.string(),
  title: z.string().max(120),
  mode: z.enum(["ask", "plan", "agent"]).optional(),
  permission: z.enum(["ask-each", "auto-write", "read-only"]).optional(),
  profileId: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  messages: z.array(messageSchema).max(MAX_MESSAGES),
});
export type Session = z.infer<typeof sessionSchema>;

const fileSchema = z.object({
  version: z.literal(2),
  activeId: z.string().optional(),
  sessions: z.array(sessionSchema),
});

export class ConversationStore {
  private sessions: Session[] = [];
  private activeId: string | undefined;
  /** Mode picked while on an unsaved draft; applied when the first message creates the record. */
  private draftMode: ConversationMode | undefined;
  private draftPermission: PermissionLevel | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    const raw = context.workspaceState.get<unknown>(SESSIONS_KEY);
    const parsed = fileSchema.safeParse(raw);
    if (parsed.success) {
      // Conversations without messages are drafts, not history: drop them (older builds
      // persisted a record on "new conversation", which piled up as empty entries).
      this.sessions = parsed.data.sessions.filter((session) => session.messages.length > 0);
      if (this.sessions.length !== parsed.data.sessions.length) {
        void this.persist();
      }
      this.activeId =
        parsed.data.activeId && this.has(parsed.data.activeId)
          ? parsed.data.activeId
          : this.sessions[0]?.id;
      return;
    }
    if (raw !== undefined) {
      // Corrupt blob: keep it under a backup key rather than dropping it silently.
      void context.workspaceState.update(`${SESSIONS_KEY}.raw`, raw);
    }
    const legacy = z.array(messageSchema).safeParse(context.workspaceState.get(LEGACY_KEY));
    if (legacy.success && legacy.data.length) {
      const now = Date.now();
      const session: Session = {
        id: crypto.randomUUID(),
        title: titleFrom(legacy.data),
        createdAt: legacy.data[0]?.createdAt ?? now,
        updatedAt: legacy.data.at(-1)?.createdAt ?? now,
        messages: legacy.data,
      };
      this.sessions = [session];
      this.activeId = session.id;
      void this.persist().then(() => context.workspaceState.update(LEGACY_KEY, undefined));
    }
  }

  list(): readonly Session[] {
    return [...this.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  active(): Session | undefined {
    return this.activeId ? this.get(this.activeId) : undefined;
  }

  get(id: string): Session | undefined {
    return this.sessions.find((s) => s.id === id);
  }

  async select(id: string): Promise<Session | undefined> {
    if (!this.has(id)) return undefined;
    this.activeId = id;
    await this.persist();
    return this.get(id);
  }

  /** Creates and activates a new conversation. */
  /**
   * Start a new conversation as a draft: nothing is persisted until the first message is
   * appended (see `append`, which creates the record then). `active()` is undefined meanwhile.
   */
  async startDraft(): Promise<void> {
    this.activeId = undefined;
    this.draftMode = undefined;
    this.draftPermission = undefined;
    await this.persist();
  }

  /** Mode for the conversation that does not exist yet (draft), if the user picked one. */
  pendingMode(): ConversationMode | undefined {
    return this.activeId ? undefined : this.draftMode;
  }

  async create(mode?: ConversationMode, profileId?: string): Promise<Session> {
    const now = Date.now();
    const session: Session = {
      id: crypto.randomUUID(),
      title: "",
      ...(mode ? { mode } : {}),
      ...(profileId ? { profileId } : {}),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.sessions.unshift(session);
    // When the cap is hit, drop the conversations that were touched longest ago.
    if (this.sessions.length > MAX_SESSIONS) {
      this.sessions = this.sessions
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_SESSIONS);
    }
    this.activeId = session.id;
    await this.persist();
    return session;
  }

  /** Permission level of the active conversation (how much the Agent may do without asking). */
  async setPermission(level: PermissionLevel): Promise<void> {
    // On a draft there is no record to store it on; the caller keeps it as the default
    // (evir.agent.permission) and it is written onto the conversation with the first message.
    const session = this.active();
    if (!session) {
      this.draftPermission = level;
      return;
    }
    session.permission = level;
    await this.persist();
  }

  /** Permission picked on a draft (see setPermission). */
  pendingPermission(): PermissionLevel | undefined {
    return this.activeId ? undefined : this.draftPermission;
  }

  /** Sets the mode of the active conversation (the toolbar toggle is per conversation). */
  async setMode(mode: ConversationMode): Promise<void> {
    // On a draft, remember the choice instead of creating an empty record for it.
    const session = this.active();
    if (!session) {
      this.draftMode = mode;
      return;
    }
    session.mode = mode;
    await this.persist();
  }

  async rename(id: string, title: string): Promise<void> {
    const session = this.get(id);
    if (!session) return;
    session.title = title.trim().slice(0, 120) || session.title;
    await this.persist();
  }

  async delete(id: string): Promise<void> {
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (this.activeId === id) {
      this.activeId = this.list()[0]?.id;
    }
    await this.persist();
  }

  /** Appends to the active session (creating one if none exists) and derives a title from the first user message. */
  /**
   * Appends to a conversation. Pass `meta.sessionId` when the message belongs to a run that
   * started in that conversation, so a reply never lands in the conversation the user
   * switched to while the model was still answering.
   */
  async append(
    message: ConversationMessage,
    meta?: { mode?: ConversationMode; profileId?: string; sessionId?: string },
  ): Promise<Session | undefined> {
    const explicit = meta?.sessionId ? this.get(meta.sessionId) : undefined;
    // A reply for a conversation that was deleted meanwhile is dropped, never re-created.
    if (meta?.sessionId && !explicit) return undefined;
    const target =
      explicit ??
      this.active() ??
      (await this.create(this.draftMode ?? meta?.mode, meta?.profileId));
    target.permission = this.draftPermission;
    this.draftMode = undefined;
    this.draftPermission = undefined;
    target.messages = [...target.messages, message].slice(-MAX_MESSAGES);
    target.updatedAt = Date.now();
    if (!target.title && message.role === "user") target.title = titleFrom([message]);
    if (meta?.mode) target.mode = meta.mode;
    if (meta?.profileId) target.profileId = meta.profileId;
    await this.persist();
    return target;
  }

  async replace(id: string, content: string): Promise<void> {
    for (const session of this.sessions) {
      const index = session.messages.findIndex((m) => m.id === id);
      if (index < 0) continue;
      session.messages[index] = { ...session.messages[index]!, content };
      await this.persist();
      return;
    }
  }

  private has(id: string): boolean {
    return this.sessions.some((s) => s.id === id);
  }

  private async persist(): Promise<void> {
    await this.context.workspaceState.update(SESSIONS_KEY, {
      version: 2,
      activeId: this.activeId,
      sessions: this.sessions,
    });
  }
}

function titleFrom(messages: ConversationMessage[]): string {
  const first = messages.find((m) => m.role === "user")?.content?.trim() ?? "";
  return first.replace(/\s+/g, " ").slice(0, 40);
}
