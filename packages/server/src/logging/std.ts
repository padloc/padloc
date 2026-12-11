import { LogEvent, Logger } from "@padloc/core/src/logging";

export class StdLogger implements Logger {
    constructor(private readonly errorsOnly = false) {}

    withContext() {
        return this;
    }

    log(type: string, data?: any) {
        const event = new LogEvent(type, data);
        const output = { event: type, time: event.time, kind: data?.kind, error: data?.error };
        if (type === "error") {
            console.error(output);
        } else if (!this.errorsOnly) {
            console.log(output);
        }
        return event;
    }

    async list() {
        return [];
    }

    async flush() {
        await Promise.all(
            [process.stdout, process.stderr].map(
                (stream) => new Promise<void>((done) => stream.write("", () => done()))
            )
        );
    }
}
