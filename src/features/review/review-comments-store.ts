import { create } from "zustand";
import { getStructuredStorage } from "../../runtime/structured-storage";

export type ReviewItemOrigin = "worktree_run" | "automation" | "approval";
export type ReviewItemStatus = "pending" | "changes_requested" | "approved" | "rejected";

export interface ReviewItemRecord {
  id: string;
  conversationId?: string | undefined;
  projectId?: string | undefined;
  title: string;
  origin: ReviewItemOrigin;
  status: ReviewItemStatus;
  summary: string;
  diffText?: string | undefined;
  changedFiles?: string[] | undefined;
  branch?: string | undefined;
  worktreeId?: string | undefined;
  worktreePath?: string | undefined;
  automationId?: string | undefined;
  createdAt: number;
  updatedAt: number;
}

export interface InlineReviewComment {
  id: string;
  file: string;
  line: number;
  side: "old" | "new";
  body: string;
  createdAt: number;
}

/**
 * Formats inline diff review comments into a crisp, unambiguous Markdown
 * prompt block for the Composer — 1:1 Codex Desktop & VS Code review UX.
 */
export function formatReviewCommentsForComposer(comments: readonly InlineReviewComment[]): string {
  if (comments.length === 0) return "";
  const lines = [
    `Please address the following ${comments.length} inline review comment${comments.length === 1 ? "" : "s"}:`,
    "",
  ];
  for (const comment of comments) {
    lines.push(`- \`${comment.file}:${comment.line}\` (${comment.side}): ${comment.body.trim()}`);
  }
  return lines.join("\n");
}

interface ReviewInboxState {
  dbItems: ReviewItemRecord[];
  loading: boolean;
  inlineComments: InlineReviewComment[];
  refresh: () => Promise<void>;
  upsertDbItem: (item: ReviewItemRecord) => Promise<void>;
  removeDbItem: (id: string) => Promise<void>;
  addInlineComment: (input: Omit<InlineReviewComment, "id" | "createdAt">) => InlineReviewComment;
  removeInlineComment: (id: string) => void;
  clearInlineComments: () => void;
}

const STORAGE_KEY_PREFIX = "review-item:";

function sortNewestFirst<T extends { updatedAt: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt);
}

export const useReviewInboxStore = create<ReviewInboxState>((set, get) => ({
  dbItems: [],
  loading: false,
  inlineComments: [],

  refresh: async () => {
    set({ loading: true });
    try {
      const all = await getStructuredStorage().readAll<ReviewItemRecord>("review_items");
      set({ dbItems: sortNewestFirst(all), loading: false });
    } catch {
      set({ dbItems: [], loading: false });
    }
  },

  upsertDbItem: async (item) => {
    await getStructuredStorage().write("review_items", `${STORAGE_KEY_PREFIX}${item.id}`, item);
    const existing = get().dbItems.filter((entry) => entry.id !== item.id);
    set({ dbItems: sortNewestFirst([item, ...existing]) });
  },

  removeDbItem: async (id) => {
    await getStructuredStorage().delete("review_items", `${STORAGE_KEY_PREFIX}${id}`);
    set({ dbItems: get().dbItems.filter((entry) => entry.id !== id) });
  },

  addInlineComment: (input) => {
    const comment: InlineReviewComment = {
      ...input,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
    };
    set({ inlineComments: [...get().inlineComments, comment] });
    return comment;
  },

  removeInlineComment: (id) => {
    set({ inlineComments: get().inlineComments.filter((c) => c.id !== id) });
  },

  clearInlineComments: () => {
    set({ inlineComments: [] });
  },
}));
