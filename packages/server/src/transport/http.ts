import { createServer, IncomingMessage, ServerResponse } from "http";
import { Receiver, Request, Sender, Response } from "@padloc/core/src/transport";
import { marshal, unmarshal } from "@padloc/core/src/encoding";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { request as requestHttps } from "https";
import { request as requestHttp } from "http";
import { Config, ConfigParam } from "@padloc/core/src/config";

export function readBody(request: IncomingMessage, maxSize = 1e7): Promise<string> {
    return new Promise((resolve, reject) => {
        const body: Buffer[] = [];
        let size = 0;

        request
            .on("data", (chunk) => {
                size += chunk.length;
                if (size > maxSize) {
                    console.error("Max request size exceeded!", size, maxSize);
                    return request.destroy(new Err(ErrorCode.MAX_REQUEST_SIZE_EXCEEDED));
                }
                body.push(chunk);
            })
            .on("error", (e) => {
                reject(e);
            })
            .on("end", () => {
                resolve(Buffer.concat(body).toString());
            });
    });
}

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

export class HTTPReceiverConfig extends Config {
    @ConfigParam("number")
    port: number = 3000;

    @ConfigParam()
    host?: string;

    @ConfigParam("number")
    maxRequestSize: number = 1e7;

    @ConfigParam()
    allowOrigin: string = "*";

    /** Path on the HTTP server for checking readiness, e.g. before routing traffic */
    @ConfigParam()
    healthCheckPath = "/healthcheck";
}

export class HTTPReceiver implements Receiver {
    private _healthCheck?: Promise<boolean>;
    private _lastHealthCheck?: { healthy: boolean; expiresAt: number };

    constructor(
        public readonly config: HTTPReceiverConfig,
        private readonly healthChecks: (() => Promise<void>)[] = []
    ) {}

    private _isHealthy() {
        if (this._lastHealthCheck && Date.now() < this._lastHealthCheck.expiresAt) {
            return this._lastHealthCheck.healthy;
        }

        if (!this._healthCheck) {
            // Share the probes across callers and keep them in flight after a response timeout.
            this._healthCheck = new Promise<boolean>((resolve) => {
                const timeout = setTimeout(() => resolve(false), 5000);
                void Promise.allSettled(this.healthChecks.map((check) => Promise.resolve().then(check))).then(
                    (results) => {
                        clearTimeout(timeout);
                        const healthy = results.every((result) => result.status === "fulfilled");
                        this._lastHealthCheck = { healthy, expiresAt: Date.now() + 5000 };
                        this._healthCheck = undefined;
                        resolve(healthy);
                    }
                );
            });
        }
        return this._healthCheck;
    }

    listen(handler: (req: Request) => Promise<Response>) {
        const server = createServer(async (httpReq, httpRes) => {
            httpRes.on("error", (e) => {
                // todo
                console.error(e);
            });

            httpRes.setHeader("Access-Control-Allow-Origin", this.config.allowOrigin);
            httpRes.setHeader("Access-Control-Allow-Methods", "OPTIONS, POST");
            httpRes.setHeader("Access-Control-Allow-Headers", "Content-Type");

            switch (httpReq.method) {
                case "OPTIONS":
                    httpRes.end();
                    break;
                case "GET":
                    // httpReq.url will include searchParams, so we parse the pathname properly
                    const url = new URL(`http://localhost${httpReq.url || ""}`);
                    if (url.pathname === this.config.healthCheckPath) {
                        httpRes.setHeader("Cache-Control", "no-store");
                        httpRes.statusCode = (await this._isHealthy()) ? 200 : 503;
                    } else {
                        // Legacy server response for GET requests
                        httpRes.statusCode = 405;
                    }
                    httpRes.end();
                    break;
                case "POST":
                    try {
                        const body = await readBody(httpReq, this.config.maxRequestSize);
                        const req = new Request().fromRaw(unmarshal(body));
                        const ipAddress = httpReq.headers["x-forwarded-for"] || httpReq.socket?.remoteAddress;
                        req.ipAddress = Array.isArray(ipAddress) ? ipAddress[0] : ipAddress;
                        const clientVersion = (req.device && req.device.appVersion) || undefined;
                        const res = await handler(req);
                        const resBody = marshal(res.toRaw(clientVersion));
                        httpRes.setHeader("Content-Type", "application/json; charset=utf-8");
                        httpRes.setHeader("Content-Length", Buffer.byteLength(resBody));
                        httpRes.write(resBody);
                    } catch (error) {
                        console.error(error);
                        httpRes.statusCode = 400;
                    }
                    httpRes.end();
                    break;
                default:
                    httpRes.statusCode = 405;
                    httpRes.end();
            }
        });

        return server.listen(this.config.port, this.config.host);
    }
}

export function request(
    urlString: string,
    method: "GET" | "POST" = "GET",
    body?: string,
    headers: { [header: string]: string } = {}
): Promise<string> {
    return new Promise((resolve, reject) => {
        const url = new URL(urlString);
        const fn = url.protocol === "https:" ? requestHttps : requestHttp;
        const req = fn(
            url,
            {
                method,
                headers,
            },
            (res) => {
                res.setEncoding("utf8");
                let resBody = "";

                res.on("data", (data) => {
                    resBody += data;
                });

                res.on("end", () => {
                    if (res.statusCode === 200) {
                        resolve(resBody);
                    } else {
                        reject(`${res.statusCode} ${res.statusMessage} - Message:\n${resBody}`);
                    }
                });

                res.on("error", (e) => reject(e));
            }
        );

        if (body) {
            req.write(body);
        }
        req.end();
    });
}

export class HTTPSender implements Sender {
    constructor(public url: string) {}

    async send(req: Request): Promise<Response> {
        const body = marshal(req.toRaw());

        const resBody = await request(this.url, "POST", body, {
            "Content-Type": "application/json",
            Accept: "application/json",
        });

        return new Response().fromRaw(unmarshal(resBody));
    }
}
