// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopStructuredStorageAdapter } from "../../../runtime/desktop-storage-adapter";
import { FtsKnowledgeRetriever } from "../fts-retrieval";
import { KeywordKnowledgeRetriever, tokenize } from "../retrieval";
import type { StoragePort } from "../../storage/storage-port";
import type {
  KnowledgeBaseRecord,
  KnowledgeChunkRecord,
  KnowledgeDocumentRecord,
  KnowledgeSourceRecord,
} from "../types";

/**
 * KNOW-2: the FTS retriever delegates scoring/rendering/no-result honesty to
 * the keyword retriever over the DB-prefiltered candidate set; non-desktop
 * runtimes keep the pure keyword path (capability branch).
 */

const invokeMock = vi.fn();

afterEach(() => {
  invokeMock.mockReset();
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown): Promise<unknown> =>
    invokeMock(command, args) as Promise<unknown>,
}));

function base(id: string): KnowledgeBaseRecord {
  return { id, name: id, enabled: true, createdAt: 1, updatedAt: 1 };
}

function source(id: string, baseId: string): KnowledgeSourceRecord {
  return {
    id,
    baseId,
    title: `source ${id}`,
    type: "local-folder",
    ref: "/docs",
    enabled: true,
    servingState: "ready",
    indexingState: "idle",
    createdAt: 1,
    updatedAt: 1,
    docCount: 1,
    chunkCount: 1,
  };
}

function document(id: string, baseId: string, title: string): KnowledgeDocumentRecord {
  return {
    id,
    sourceId: `s-${baseId}`,
    baseId,
    title,
    location: `/docs/${id}.md`,
    contentHash: "x".repeat(8),
    charCount: 10,
    updatedAt: 1,
  };
}

function chunk(id: string, baseId: string, heading: string, text: string): KnowledgeChunkRecord {
  return {
    id,
    sourceId: `s-${baseId}`,
    documentId: `d-${baseId}`,
    baseId,
    ordinal: 0,
    text,
    heading,
    updatedAt: 1,
  };
}

function storage(
  rows: Partial<Record<"bases" | "sources" | "documents" | "chunks", unknown[]>>,
  nativeSearch = true,
): StoragePort {
  const native = new DesktopStructuredStorageAdapter();
  return {
    ...(nativeSearch ? { searchKnowledge: native.searchKnowledge.bind(native) } : {}),
    readAll: (entity: string) => {
      const table = (
        {
          knowledge_bases: rows.bases,
          knowledge_sources: rows.sources,
          knowledge_documents: rows.documents,
          knowledge_chunks: rows.chunks,
        } as Record<string, unknown[] | undefined>
      )[entity];
      return Promise.resolve([...(table ?? [])]);
    },
  } as unknown as StoragePort;
}

describe("tokenize (shared)", () => {
  it("produces word tokens and CJK bigrams", () => {
    const tokens = tokenize("Deploy 部署流程 notes");
    expect(tokens.has("deploy")).toBe(true);
    expect(tokens.has("notes")).toBe(true);
    expect(tokens.has("部署")).toBe(true);
    expect(tokens.has("署流")).toBe(true);
  });
});

describe("FtsKnowledgeRetriever (KNOW-2)", () => {
  it("scores the DB-prefiltered candidate set with keyword semantics", async () => {
    invokeMock.mockResolvedValue({
      searched: true,
      bases: [base("b1")],
      sources: [source("s-b1", "b1")],
      documents: [document("d-b1", "b1", "Deploy guide")],
      chunks: [chunk("c1", "b1", "Deploy", "database indexing strategy for deployment")],
    });

    const store = storage({
      bases: [base("b1")],
      sources: [source("s-b1", "b1")],
      documents: [document("d-b1", "b1", "Deploy guide")],
      chunks: [
        chunk("c1", "b1", "Deploy", "database indexing strategy for deployment"),
        chunk("c2", "b1", "Cooking", "unrelated recipe the prefilter excluded"),
      ],
    });

    const readAll = vi.spyOn(store, "readAll");
    const retriever = new FtsKnowledgeRetriever();
    const result = await retriever.retrieve(store, {
      baseIds: ["b1"],
      query: "deployment strategy",
    });
    expect(result.noResult).toBe(false);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.chunk.id).toBe("c1");
    expect(result.context).toContain("Deploy guide");
    expect(readAll).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(
      "knowledge_fts_search",
      expect.objectContaining({ baseIds: ["b1"] }),
    );
  });

  it("an empty candidate set is an honest no-result (searched, nothing matched)", async () => {
    invokeMock.mockResolvedValue({
      searched: true,
      bases: [],
      sources: [],
      documents: [],
      chunks: [],
    });

    const store = storage({
      bases: [base("b1")],
      sources: [source("s-b1", "b1")],
      documents: [document("d-b1", "b1", "Guide")],
      chunks: [chunk("c1", "b1", "", "nothing relevant")],
    });
    const result = await new FtsKnowledgeRetriever().retrieve(store, {
      baseIds: ["b1"],
      query: "deployment strategy",
    });
    expect(result.noResult).toBe(true);
    expect(result.results).toHaveLength(0);
  });

  it.each([true, false])(
    "matches keyword no-result semantics when only disabled bases have hits (another base enabled: %s)",
    async (enabled) => {
      const store = storage({
        bases: [
          { ...base("b1"), enabled: false },
          { ...base("b2"), enabled },
        ],
        sources: [source("s-b1", "b1")],
        documents: [document("d-b1", "b1", "Private")],
        chunks: [chunk("c1", "b1", "Deploy", "deployment guide")],
      });
      const query = { baseIds: ["b1", "b2"], query: "deployment" };
      const expected = await new KeywordKnowledgeRetriever().retrieve(store, query);
      expect(expected.noResult).toBe(enabled);
      const readAll = vi.spyOn(store, "readAll");
      invokeMock.mockResolvedValueOnce({
        searched: enabled,
        bases: [],
        sources: [],
        documents: [],
        chunks: [],
      });
      await expect(new FtsKnowledgeRetriever().retrieve(store, query)).resolves.toEqual(expected);
      expect(readAll).not.toHaveBeenCalled();
      expect(invokeMock).toHaveBeenCalledOnce();
    },
  );

  it("non-desktop runtimes delegate to the keyword retriever (capability branch)", async () => {
    const store = storage(
      {
        bases: [base("b1")],
        sources: [source("s-b1", "b1")],
        documents: [document("d-b1", "b1", "Guide")],
        chunks: [chunk("c1", "b1", "Deploy", "database indexing strategy")],
      },
      false,
    );
    const spy = vi.spyOn(KeywordKnowledgeRetriever.prototype, "retrieve");
    const result = await new FtsKnowledgeRetriever().retrieve(store, {
      baseIds: ["b1"],
      query: "deployment strategy",
    });
    expect(spy).toHaveBeenCalled();
    expect(result.noResult).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("an FTS failure falls back to the keyword scan instead of faking no-result", async () => {
    invokeMock.mockRejectedValue(new Error("ipc stall"));

    const store = storage({
      bases: [base("b1")],
      sources: [source("s-b1", "b1")],
      documents: [document("d-b1", "b1", "Guide")],
      chunks: [chunk("c1", "b1", "Deploy", "database indexing strategy")],
    });
    const result = await new FtsKnowledgeRetriever().retrieve(store, {
      baseIds: ["b1"],
      query: "deployment strategy",
    });
    expect(result.noResult).toBe(false);
    expect(result.results[0]?.chunk.id).toBe("c1");
  });

  it("uses legacy ready sources but rejects mismatched or disabled references", async () => {
    const rows = {
      searched: true,
      bases: [base("b1")],
      sources: [{ id: "s-b1", baseId: "b1", title: "Legacy", enabled: true, status: "ready" }],
      documents: [document("d-b1", "b1", "Guide")],
      chunks: [chunk("c1", "b1", "Deploy", "database indexing strategy")],
    };
    const store = storage({});
    const readAll = vi.spyOn(store, "readAll");
    const retriever = new FtsKnowledgeRetriever();
    const search = () => retriever.retrieve(store, { baseIds: ["b1"], query: "database" });
    invokeMock.mockResolvedValueOnce(rows);
    expect((await search()).results[0]?.sourceTitle).toBe("Legacy");
    for (const change of [
      { sources: [{ ...source("s-b1", "b1"), enabled: false }] },
      { sources: [source("s-b1", "another-base")] },
      { documents: [document("d-b1", "another-base", "Private")] },
      { documents: [{ ...document("d-b1", "b1", "Private"), sourceId: "other" }] },
    ]) {
      invokeMock.mockResolvedValueOnce({ ...rows, ...change });
      expect(await search()).toEqual({ context: "", results: [], noResult: true });
    }
    expect(readAll).not.toHaveBeenCalled();
  });

  it("rescans when the host returns an incompatible payload", async () => {
    invokeMock.mockResolvedValueOnce(["c1"]);
    const store = storage({
      bases: [base("b1")],
      sources: [source("s-b1", "b1")],
      documents: [document("d-b1", "b1", "Guide")],
      chunks: [chunk("c1", "b1", "Deploy", "database indexing strategy")],
    });
    const result = await new FtsKnowledgeRetriever().retrieve(store, {
      baseIds: ["b1"],
      query: "database",
    });
    expect(result.results[0]?.chunk.id).toBe("c1");
  });

  it("skips storage entirely for stop words in both retrieval paths", async () => {
    for (const native of [true, false]) {
      const store = storage({}, native);
      const readAll = vi.spyOn(store, "readAll");
      const result = await new FtsKnowledgeRetriever().retrieve(store, {
        baseIds: ["b1"],
        query: "the and for",
      });
      expect(result.noResult).toBe(false);
      expect(readAll).not.toHaveBeenCalled();
    }
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
