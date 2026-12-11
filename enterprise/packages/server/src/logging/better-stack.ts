import { API } from "@padloc/core/src/api";
import { Config, ConfigParam } from "@padloc/core/src/config";
import { ErrorCode } from "@padloc/core/src/error";
import { LogEvent, Logger } from "@padloc/core/src/logging";

const errorCodes = new Set<unknown>(Object.values(ErrorCode));

export class BetterStackLoggerConfig extends Config {
    @ConfigParam()
    host = "";

    @ConfigParam("string", true)
    token = "";
}

interface ErrorEventData {
    kind?: unknown;
    error?: { code?: unknown };
    request?: { method?: unknown };
}

export class BetterStackLogger implements Logger {
    private readonly _url: URL;
    private readonly _pending = new Set<Promise<void>>();
    private _lastDeliveryWarning?: number;

    constructor(private readonly _config: BetterStackLoggerConfig) {
        if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.betterstackdata\.com$/i.test(_config.host) || !_config.token.trim()) {
            throw new Error("Better Stack logging requires an ingest host and source token.");
        }
        this._url = new URL(`https://${_config.host}/`);
    }

    withContext() {
        return this;
    }

    async list() {
        return [];
    }

    log(type: string, data?: ErrorEventData) {
        const event = new LogEvent(type, data);
        if (type === "error" && this._pending.size < 16) {
            const method = API.prototype.handlerDefinitions.find(
                ({ method }) => method === data?.request?.method
            )?.method;
            const code = errorCodes.has(data?.error?.code) ? data?.error?.code : ErrorCode.UNKNOWN_ERROR;
            const pending = this._send({
                dt: event.time.toISOString(),
                level: "error",
                event: "padloc_reportable_error",
                kind: data?.kind === "uncaught_exception" ? "uncaught_exception" : "request",
                code,
                method,
            }).finally(() => this._pending.delete(pending));
            this._pending.add(pending);
        }
        return event;
    }

    async flush() {
        await Promise.all(this._pending);
    }

    private async _send(event: Record<string, unknown>) {
        try {
            const response = await fetch(this._url, {
                method: "POST",
                headers: { Authorization: `Bearer ${this._config.token}`, "Content-Type": "application/json" },
                body: JSON.stringify(event),
                redirect: "error",
                signal: AbortSignal.timeout(3000),
            });
            await response.body?.cancel();
            if (!response.ok) {
                throw new Error();
            }
        } catch {
            const now = Date.now();
            if (this._lastDeliveryWarning === undefined || now - this._lastDeliveryWarning >= 60000) {
                this._lastDeliveryWarning = now;
                console.warn("Could not deliver a Padloc error event to Better Stack.");
            }
        }
    }
}
