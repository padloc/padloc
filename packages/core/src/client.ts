import { translate as $l } from "@padloc/locale/src/translate";
import { API, AuthInfo, PromiseWithProgress } from "./api";
import { Sender, Request, Response, RequestProgress } from "./transport";
import { DeviceInfo } from "./platform";
import { Session } from "./session";
import { Account } from "./account";
import { Err, ErrorCode } from "./error";
import { Serializable } from "./encoding";

function localizeServerError(message: string) {
    // Older servers also send the recipient as part of this message.
    const prefix = "Failed to send email to ";
    return message.startsWith(prefix) ? $l("Failed to send email to {0}", message.slice(prefix.length)) : $l(message);
}

/**
 * Client state, keeping track of [[session]], [[account]] and [[device]] info
 */
export interface ClientState {
    /** Current session */
    session: Session | null;
    /** Currently logged in account */
    account: Account | null;
    authInfo?: AuthInfo | null;
    /** info about current device */
    device: DeviceInfo;
}

/**
 * Client-side interface for Client-Server communication. Manages serialization,
 * authentication and some state like current session and account.
 */
export class Client extends API {
    online = true;

    constructor(
        /** Object for storing state */
        public state: ClientState,
        /** [[Sender]] implementation used for sending/receiving requests */
        private sender: Sender,
        private hook?: (req: Request, res: Response | null, err: Err | null) => void
    ) {
        super();

        for (const { method, output } of this.handlerDefinitions) {
            (this as unknown as Record<string, unknown>)[method] = (input: Serializable | string | undefined) => {
                const progress = new RequestProgress();
                const promise = this.call(
                    method,
                    typeof input === "undefined" ? [] : [input instanceof Serializable ? input.toRaw() : input],
                    progress
                ).then((res) => {
                    return output
                        ? Array.isArray(res.result)
                            ? res.result.map((each) => new output().fromRaw(each))
                            : new output().fromRaw(res.result)
                        : res.result;
                }) as PromiseWithProgress<any>;
                promise.progress = progress;
                return promise;
            };
        }
    }

    /** The current session */
    get session() {
        return this.state.session;
    }

    /** Generic method for making an RPC call */
    async call(method: string, params?: any[], progress?: RequestProgress): Promise<Response> {
        const { session } = this.state;

        // Older servers interpret a missing directory as a request to disable it.
        // Echo only their current preferences. The server checks the org revision
        // and retains its own credential, which must never enter the update.
        if (
            method === "updateOrg" &&
            params?.[0]?.id &&
            !this.state.authInfo?.serverCapabilities.includes("directorySettings")
        ) {
            const { result } = await this.call("getOrg", [params[0].id]);
            if (result.directory) {
                const { syncProvider, syncMembers, syncGroups } = result.directory;
                params = [{ ...params[0], directory: { syncProvider, syncMembers, syncGroups } }];
            }
        }

        const req = new Request();
        req.method = method;
        req.params = params;
        req.device = this.state.device;

        if (session) {
            await session.authenticate(req);
        }

        let res;

        try {
            res = await this.sender.send(req, progress);
        } catch (e) {
            if (progress) {
                progress.error = e;
            }
            this.hook && this.hook(req, null, e);
            throw e;
        }

        if (res.error) {
            const err = new Err(res.error.code as ErrorCode, localizeServerError(res.error.message || ""));
            if (progress) {
                progress.error = err;
            }
            this.hook && this.hook(req, res, err);
            throw err;
        }

        if (session && !(await session.verify(res))) {
            const err = new Err(ErrorCode.INVALID_RESPONSE);
            if (progress) {
                progress.error = err;
            }
            this.hook && this.hook(req, res, err);
            throw err;
        }

        this.hook && this.hook(req, res, null);
        return res;
    }
}
