import { z } from "zod";
import { logger } from "../logging/logger";
import type { StoragePort } from "../storage/storage-port";
import {
  KeywordKnowledgeRetriever,
  scoreKnowledge,
  tokenize,
  type KnowledgeRetrievalInput,
  type KnowledgeRetrievalResult,
  type KnowledgeRetriever,
} from "./retrieval";
import {
  knowledgeBaseSchema,
  knowledgeChunkSchema,
  knowledgeDocumentSchema,
  knowledgeSourceSchema,
} from "./types";

// One IPC response contains only the ranked chunks and the distinct metadata
// needed for provenance and access checks. Older sources can have status only.
const MAX_CANDIDATES = 256;
const candidateSet = z.object({
  searched: z.boolean(),
  chunks: knowledgeChunkSchema.array().max(MAX_CANDIDATES),
  bases: knowledgeBaseSchema.pick({ id: true, enabled: true }).array().max(MAX_CANDIDATES),
  documents: knowledgeDocumentSchema
    .pick({ id: true, baseId: true, sourceId: true, title: true, location: true })
    .array()
    .max(MAX_CANDIDATES),
  sources: knowledgeSourceSchema
    .pick({ id: true, baseId: true, title: true, enabled: true, servingState: true, status: true })
    .partial({ servingState: true })
    .array()
    .max(MAX_CANDIDATES),
});

export class FtsKnowledgeRetriever implements KnowledgeRetriever {
  constructor(private readonly fallback: KnowledgeRetriever = new KeywordKnowledgeRetriever()) {}

  async retrieve(
    storage: StoragePort,
    input: KnowledgeRetrievalInput,
  ): Promise<KnowledgeRetrievalResult> {
    if (!storage.searchKnowledge) return this.fallback.retrieve(storage, input);
    const tokens = tokenize(input.query);
    if (!input.baseIds.length || !tokens.size) {
      return { results: [], context: "", noResult: false };
    }
    try {
      const rows = candidateSet.parse(await storage.searchKnowledge([...tokens], input.baseIds));
      if (!rows.searched || !rows.chunks.length) {
        return { results: [], context: "", noResult: rows.searched };
      }
      return scoreKnowledge(input, rows, tokens);
    } catch (error) {
      // A broken index or incompatible IPC response is not a negative match.
      logger.warn("knowledge", "knowledge.fts-fallback", {
        errorType: error instanceof Error ? error.name : "Error",
      });
      return this.fallback.retrieve(storage, input);
    }
  }
}
