import { createServer, IncomingMessage, ServerResponse } from "http";
import { readBody } from "@padloc/server/src/transport/http";

export async function readJsonObject<T extends object>(request: IncomingMessage): Promise<T> {
    const body = JSON.parse(await readBody(request));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new Error("Expected a JSON object.");
    }
    return body;
}

// Node's HTTP server doesn't await request listeners. Keep failures local to the request.
export function createRequestServer(
    handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
    sendError: (res: ServerResponse) => void = (res) => {
        res.statusCode = 500;
        res.end();
    }
) {
    return createServer(async (req, res) => {
        try {
            await handle(req, res);
        } catch {
            if (res.destroyed || res.writableEnded) {
                return;
            }
            if (res.headersSent) {
                res.destroy();
                return;
            }
            sendError(res);
        }
    });
}
