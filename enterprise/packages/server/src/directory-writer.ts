import { Storage, inTransaction } from "@padloc/core/src/storage";
import { ErrorCode } from "@padloc/core/src/error";
import { DirectoryActivity, DirectoryConnection, readDirectoryRecord } from "@padloc/server/src/directory";

// Replay only buffered directory changes. No socket reads, notifications or
// other external side effects belong inside the retryable callback.
export async function writeDirectory<T>(storage: Storage, change: () => Promise<T>) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await inTransaction(storage, change);
        } catch (error) {
            if (error.code !== ErrorCode.OUTDATED_REVISION || attempt >= 3) throw error;
            await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
        }
    }
}

interface Outcome {
    changed?: boolean;
    completedPoll?: boolean;
    error?: { status?: number; detail: string; operation?: string };
}

// Activity is best effort. A diagnostics failure must never ask a provider to
// retry a committed change. The per-store queue also supports test adapters.
const queues = new WeakMap<Storage, Map<string, Promise<void>>>();
export async function recordActivity(storage: Storage, id: string, operation: string, outcome: Outcome) {
    const time = new Date().toISOString();
    const writes = queues.get(storage) ?? new Map<string, Promise<void>>();
    queues.set(storage, writes);
    const previous = writes.get(id) ?? Promise.resolve();
    const write = previous
        .then(() =>
            writeDirectory(storage, async () => {
                if (!(await readDirectoryRecord(storage, DirectoryConnection, id))) return;
                const activity =
                    (await readDirectoryRecord(storage, DirectoryActivity, id)) ?? new DirectoryActivity(id);
                activity.lastAttempt = time;
                activity.lastOperation = operation;
                activity.lastOutcome = outcome.error ? "error" : outcome.changed ? "changed" : "unchanged";
                if (outcome.error) {
                    activity.recentErrors = [{ time, operation, ...outcome.error }, ...activity.recentErrors].slice(
                        0,
                        5
                    );
                } else {
                    if (outcome.changed) activity.lastUpdate = time;
                    if (outcome.completedPoll) activity.lastPoll = time;
                }
                await storage.save(activity);
            })
        )
        .catch(() => {
            console.warn("Could not save directory sync activity.");
        });
    writes.set(id, write);
    await write;
    if (writes.get(id) === write) writes.delete(id);
}
