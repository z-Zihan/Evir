import type * as vscode from "vscode";
import { z } from "zod";
import type { ConversationMessage, ConversationMode } from "./types";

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
  mode: z.enum(["ask", "agent"]).optional(),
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

  constructor(private readonly context: vscode.ExtensionContext) {
    const raw = context.workspaceState.get<unknown>(SESSIONS_KEY);
    const parsed = fileSchema.safeParse(raw);
    if (parsed.success) {
      this.sessions = parsed.data.sessions;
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
      void this.persist();
      void context.workspaceState.update(LEGACY_KEY, undefined);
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
    // Drop the oldest *other* conversations when the cap is hit; never the new one.
    if (this.sessions.length > MAX_SESSIONS) {
      this.sessions = this.sessions
        .filter((s, index) => index < MAX_SESSIONS || s.id === session.id)
        .slice(0, MAX_SESSIONS);
    }
    this.activeId = session.id;
    await this.persist();
    return session;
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
  async append(
    message: ConversationMessage,
    meta?: { mode?: ConversationMode; profileId?: string },
  ): Promise<Session | undefined> {
    let session = this.active();
    if (!session) session = await this.create(meta?.mode, meta?.profileId);
    session.messages = [...session.messages, message].slice(-MAX_MESSAGES);
    session.updatedAt = Date.now();
    if (!session.title && message.role === "user") session.title = titleFrom([message]);
    if (meta?.mode) session.mode = meta.mode;
    if (meta?.profileId) session.profileId = meta.profileId;
    await this.persist();
    return session;
  }

  async replace(id: string, content: string): Promise<void> {
    const session = this.active();
    if (!session) return;
    session.messages = session.messages.map((m) => (m.id === id ? { ...m, content } : m));
    await this.persist();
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
