import packageJson from "../../../package.json";
import { currentPlatform } from "../shortcuts/platform";
import { redactLogValue } from "./redaction";
const MAX_ENTRIES = 1000;
const MAX_QUEUE = 500;
const FLUSH_THRESHOLD = 25;
const FLUSH_INTERVAL_MS = 2000;
const MAX_SINK_FAILURES = 3;
const AUDIT_CHANNELS = new Set([
    "approval",
    "tool",
    "security",
    "computer-use",
    "background-tasks",
]);
const PERFORMANCE_CHANNELS = new Set(["usage", "performance"]);
export function logCategoryOf(channel) {
    if (AUDIT_CHANNELS.has(channel))
        return "audit";
    if (PERFORMANCE_CHANNELS.has(channel))
        return "performance";
    return "app";
}
export class Logger {
    buffer = [];
    listeners = new Set();
    sessionId = crypto.randomUUID();
    windowId = crypto.randomUUID();
    conversationCorrelations = new Map();
    sink;
    sinkDisabled = false;
    sinkFailures = 0;
    queue = [];
    droppedCount = 0;
    flushTimer;
    currentFlush = Promise.resolve();
    log(level, channel, message, data) {
        const redactedMessage = redactLogValue(message);
        const inputConversationId = typeof data?.conversationId === "string" ? data.conversationId : undefined;
        const enrichedData = inputConversationId
            ? { ...this.conversationCorrelations.get(inputConversationId), ...data }
            : data;
        const redactedData = enrichedData === undefined
            ? undefined
            : redactLogValue(enrichedData);
        const correlation = redactedData ?? {};
        const stringField = (key) => typeof correlation[key] === "string" ? correlation[key] : undefined;
        const conversationId = stringField("conversationId");
        const threadId = stringField("threadId") ?? conversationId;
        const projectId = stringField("projectId");
        const runId = stringField("runId");
        const planId = stringField("planId");
        const stepId = stringField("stepId");
        const toolCallId = stringField("toolCallId");
        const requestId = stringField("requestId");
        const browserSessionId = stringField("browserSessionId");
        const actionId = stringField("actionId");
        const evidenceId = stringField("evidenceId");
        const durationMs = typeof correlation.durationMs === "number" ? correlation.durationMs : undefined;
        const entry = {
            timestamp: new Date().toISOString(),
            level,
            channel,
            event: redactedMessage,
            message: redactedMessage,
            appVersion: packageJson.version,
            platform: currentPlatform(),
            sessionId: this.sessionId,
            windowId: this.windowId,
            ...(conversationId ? { conversationId } : {}),
            ...(threadId ? { threadId } : {}),
            ...(projectId ? { projectId } : {}),
            ...(runId ? { runId } : {}),
            ...(planId ? { planId } : {}),
            ...(stepId ? { stepId } : {}),
            ...(toolCallId ? { toolCallId } : {}),
            ...(requestId ? { requestId } : {}),
            ...(browserSessionId ? { browserSessionId } : {}),
            ...(actionId ? { actionId } : {}),
            ...(evidenceId ? { evidenceId } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(redactedData !== undefined ? { data: redactedData } : {}),
        };
        this.buffer.push(entry);
        if (this.buffer.length > MAX_ENTRIES) {
            this.buffer.shift();
        }
        this.enqueue(entry);
        this.emitChange();
    }
    bindConversationCorrelation(conversationId, correlation) {
        this.conversationCorrelations.set(conversationId, {
            ...this.conversationCorrelations.get(conversationId),
            ...correlation,
        });
    }
    latestActionId() {
        for (let index = this.buffer.length - 1; index >= 0; index -= 1) {
            const actionId = this.buffer[index]?.actionId;
            if (actionId)
                return actionId;
        }
        return undefined;
    }
    attachSink(sink) {
        this.sink = sink;
        this.sinkDisabled = false;
        this.sinkFailures = 0;
        void this.flush();
    }
    persistenceStatus() {
        return {
            active: this.sink !== undefined && !this.sinkDisabled,
            directory: this.sink?.directory ?? null,
        };
    }
    debug(channel, message, data) {
        this.log("debug", channel, message, data);
    }
    info(channel, message, data) {
        this.log("info", channel, message, data);
    }
    warn(channel, message, data) {
        this.log("warn", channel, message, data);
    }
    error(channel, message, data) {
        this.log("error", channel, message, data);
    }
    getEntries(filter) {
        if (!filter) {
            return [...this.buffer];
        }
        return this.buffer.filter((entry) => (filter.level === undefined || entry.level === filter.level) &&
            (filter.channel === undefined || entry.channel === filter.channel));
    }
    clear() {
        this.buffer.length = 0;
        this.emitChange();
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    flush() {
        if (this.flushTimer !== undefined) {
            clearTimeout(this.flushTimer);
            this.flushTimer = undefined;
        }
        const previous = this.currentFlush;
        const run = previous.catch(() => undefined).then(() => this.drainQueue());
        this.currentFlush = run;
        return run;
    }
    drainQueue = async () => {
        if (this.sink === undefined || this.sinkDisabled) {
            this.queue.length = 0;
            return;
        }
        while (this.queue.length > 0 && this.sink !== undefined && !this.sinkDisabled) {
            const batch = this.queue;
            this.queue = [];
            for (const queued of batch) {
                try {
                    await this.sink.append(queued.category, queued.line);
                    this.sinkFailures = 0;
                }
                catch {
                    this.sinkFailures += 1;
                    if (this.sinkFailures >= MAX_SINK_FAILURES) {
                        this.sinkDisabled = true;
                        this.buffer.push({
                            timestamp: new Date().toISOString(),
                            level: "warn",
                            channel: "app",
                            event: "app.log-persistence-disabled",
                            message: "app.log-persistence-disabled",
                            appVersion: packageJson.version,
                            platform: currentPlatform(),
                            sessionId: this.sessionId,
                            windowId: this.windowId,
                            data: { droppedCount: this.droppedCount },
                        });
                        this.emitChange();
                        return;
                    }
                }
            }
        }
    };
    enqueue(entry) {
        if (this.sinkDisabled)
            return;
        // Queue even before a sink attaches so startup events persist once the
        // desktop file sink is ready; the cap keeps the pre-attach window bounded.
        this.queue.push({ category: logCategoryOf(entry.channel), line: JSON.stringify(entry) });
        if (this.queue.length > MAX_QUEUE) {
            const removed = this.queue.length - MAX_QUEUE;
            this.queue.splice(0, removed);
            this.droppedCount += removed;
        }
        if (this.sink === undefined)
            return;
        const flushNow = entry.level === "error" || entry.level === "fatal" || AUDIT_CHANNELS.has(entry.channel);
        if (flushNow || this.queue.length >= FLUSH_THRESHOLD) {
            void this.flush();
            return;
        }
        if (this.flushTimer === undefined) {
            this.flushTimer = setTimeout(() => {
                this.flushTimer = undefined;
                void this.flush();
            }, FLUSH_INTERVAL_MS);
        }
    }
    emitChange() {
        for (const listener of this.listeners)
            listener();
    }
    exportLogs() {
        return JSON.stringify(this.buffer);
    }
}
const loggerGlobal = globalThis;
export const logger = (loggerGlobal.__evirLogger ??= new Logger());
