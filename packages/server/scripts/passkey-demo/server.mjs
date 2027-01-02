import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
} from "@simplewebauthn/server";

const rpID = "localhost";
const port = 3219;
const host = `${rpID}:${port}`;
const origin = "http://" + host;
const accounts = new Map();
const pending = new Map();
const assets = new Map([
    ["/", ["index.html", "text/html"]],
    ["/demo.js", ["demo.js", "text/javascript"]],
    ["/demo.css", ["demo.css", "text/css"]],
]);

async function options(register) {
    for (const [id, entry] of pending) if (entry.expires <= Date.now()) pending.delete(id);
    if (pending.size >= 100 || (register && accounts.size >= 50)) throw Error();
    // Never request unrelated localhost credentials when this instance has no accounts.
    if (!register && !accounts.size) return { empty: true };
    const publicKey = register
        ? await generateRegistrationOptions({
              rpID,
              rpName: "Harbor Demo",
              userName: "alex+" + randomUUID().slice(0, 6) + "@example.test",
              supportedAlgorithmIDs: [-7],
              authenticatorSelection: { residentKey: "required", userVerification: "required" },
              attestationType: "none",
          })
        : await generateAuthenticationOptions({
              rpID,
              userVerification: "required",
              allowCredentials: Array.from(accounts.keys(), (id) => ({ id })),
          });
    const id = randomUUID();
    pending.set(id, { register, challenge: publicKey.challenge, user: publicKey.user, expires: Date.now() + 300000 });
    return { id, publicKey };
}

async function verify({ id, response }) {
    const entry = pending.get(id);
    pending.delete(id);
    if (!entry || entry.expires <= Date.now()) throw Error();
    const common = {
        response,
        expectedChallenge: entry.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
    };
    if (entry.register) {
        const { verified, registrationInfo } = await verifyRegistrationResponse({
            ...common,
            supportedAlgorithmIDs: [-7],
        });
        if (!verified || !registrationInfo || accounts.has(registrationInfo.credential.id)) throw Error();
        const { credential } = registrationInfo;
        accounts.set(credential.id, { credential, user: entry.user });
        return { name: entry.user.name };
    }
    const account = accounts.get(response.id);
    if (!account || response.response.userHandle !== account.user.id) throw Error();
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        ...common,
        credential: account.credential,
    });
    if (!verified) throw Error();
    account.credential.counter = authenticationInfo.newCounter;
    return { name: account.user.name };
}

createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; frame-src chrome-extension:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    );
    if (req.headers.host !== host) return res.writeHead(403).end();
    try {
        const asset = assets.get(req.url);
        if (req.method === "GET" && asset) {
            const file = await readFile(new URL(asset[0], import.meta.url));
            return res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" }).end(file);
        }
        if (
            req.method !== "POST" ||
            req.headers.origin !== origin ||
            req.headers["content-type"] !== "application/json"
        )
            return res.writeHead(403).end();
        let body = "";
        req.setEncoding("utf8");
        for await (const part of req) {
            body += part;
            if (body.length > 65536) return res.writeHead(413).end();
        }
        const data = JSON.parse(body);
        let result;
        if (req.url === "/register" || req.url === "/signin") result = await options(req.url === "/register");
        else if (req.url === "/verify") result = await verify(data);
        else return res.writeHead(404).end();
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch {
        res.writeHead(400).end();
    }
}).listen(port, "127.0.0.1", () => console.log("Passkey demo running at " + origin));
