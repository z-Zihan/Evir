import Dexie from "dexie";
import { dexieDatabaseName } from "../profile/profile-scope";
export class EvirDB extends Dexie {
    projects;
    providers;
    conversations;
    messages;
    attachments;
    usage_records;
    mcpServers;
    settings;
    agentRuns;
    taskBriefs;
    plans;
    runSteps;
    runEvents;
    agentAssignments;
    approvals;
    toolExecutions;
    artifacts;
    memories;
    traces;
    plugins;
    knowledge_bases;
    knowledge_sources;
    knowledge_documents;
    knowledge_chunks;
    constructor(name = dexieDatabaseName()) {
        super(name);
        this.version(1).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            usage_records: "id, conversationId, createdAt",
            settings: "name",
        });
        this.version(2).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            settings: "name",
        });
        this.version(3).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
        });
        this.version(4).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            toolExecutions: "id, runId, createdAt",
        });
        this.version(5).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            toolExecutions: "id, runId, createdAt",
            artifacts: "id, relatedEntityId, createdAt",
        });
        this.version(6).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            toolExecutions: "id, runId, createdAt",
            artifacts: "id, relatedEntityId, createdAt",
            memories: "id, scope, type, updatedAt, enabled, pinned",
        });
        this.version(7).stores({
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            taskBriefs: "id, runId, conversationId, version, updatedAt",
            plans: "id, runId, conversationId, revision, updatedAt",
            runSteps: "id, runId, planId, status",
            runEvents: "id, runId, conversationId, timestamp, type",
            agentAssignments: "id, parentRunId, nodeId, status",
            approvals: "id, runId, nodeId, status",
            toolExecutions: "id, runId, createdAt",
            artifacts: "id, relatedEntityId, createdAt",
            memories: "id, scope, type, updatedAt, enabled, pinned",
        });
        this.version(8).stores({
            projects: "id",
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            taskBriefs: "id, runId, conversationId, version, updatedAt",
            plans: "id, runId, conversationId, revision, updatedAt",
            runSteps: "id, runId, planId, status",
            runEvents: "id, runId, conversationId, timestamp, type",
            agentAssignments: "id, parentRunId, nodeId, status",
            approvals: "id, runId, nodeId, status",
            toolExecutions: "id, runId, createdAt",
            artifacts: "id, relatedEntityId, createdAt",
            memories: "id, scope, type, updatedAt, enabled, pinned",
        });
        this.version(9).stores({
            projects: "id",
            providers: "id",
            conversations: "id, updatedAt",
            messages: "id, conversationId, createdAt",
            attachments: "id, messageId",
            usage_records: "id, conversationId, createdAt",
            mcpServers: "id",
            settings: "name",
            agentRuns: "id, conversationId, updatedAt",
            taskBriefs: "id, runId, conversationId, version, updatedAt",
            plans: "id, runId, conversationId, revision, updatedAt",
            runSteps: "id, runId, planId, status",
            runEvents: "id, runId, conversationId, timestamp, type",
            agentAssignments: "id, parentRunId, nodeId, status",
            approvals: "id, runId, nodeId, status",
            toolExecutions: "id, runId, createdAt",
            artifacts: "id, relatedEntityId, createdAt",
            memories: "id, scope, type, updatedAt, enabled, pinned",
            traces: "id, conversationId, startedAt",
            plugins: "id",
        });
        this.version(10).stores({
            knowledge_bases: "id, updatedAt",
            knowledge_sources: "id, baseId, type, status",
            knowledge_documents: "id, sourceId, baseId",
            knowledge_chunks: "id, documentId, sourceId, baseId",
        });
    }
}
export const db = new EvirDB();
