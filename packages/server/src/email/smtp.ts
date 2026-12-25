import { formatTranslation } from "@padloc/locale/src/translate";
import { Message, MessageData, Messenger, MessageContent } from "@padloc/core/src/messenger";
import { createTransport, Transporter, TransportOptions } from "nodemailer";
import { Config, ConfigParam } from "@padloc/core/src/config";
import { readFileSync, readdirSync } from "fs";
import { Err, ErrorCode } from "@padloc/core/src/error";
import { resolve } from "path";
import dompurify from "../tools/dompurify";

export class SMTPConfig extends Config {
    constructor(init: Partial<SMTPConfig> = {}) {
        super();
        Object.assign(this, init);
    }

    @ConfigParam()
    host: string = "localhost";

    @ConfigParam("number")
    port: number = 1025;

    @ConfigParam("boolean")
    secure: boolean = false;

    @ConfigParam("boolean")
    ignoreTLS: boolean = false;

    @ConfigParam()
    user: string = "";

    @ConfigParam("string", true)
    password: string = "";

    templateDir: string = "";

    @ConfigParam()
    from?: string;
}

export class SMTPSender implements Messenger {
    private _transporter: Transporter;
    private _healthTransporter: Transporter;

    private _headers: { filename: string; content: Buffer; cid: string }[] = [];
    private _templates = new Map<string, string>();

    constructor(private config: SMTPConfig) {
        let auth = null;
        if (config.user && config.password) {
            auth = {
                user: config.user,
                pass: config.password,
            };
        }
        const options = {
            host: config.host,
            port: config.port,
            secure: config.secure,
            auth: auth,
            ignoreTLS: config.ignoreTLS,
        };
        this._transporter = createTransport(options as TransportOptions);
        this._healthTransporter = createTransport({
            ...options,
            dnsTimeout: 2000,
            connectionTimeout: 2000,
            greetingTimeout: 2000,
            socketTimeout: 3000,
        } as TransportOptions);

        this._loadTemplates(this.config.templateDir);
    }

    async checkHealth() {
        await this._healthTransporter.verify();
    }

    private _loadTemplates(templateDir: string) {
        const files = readdirSync(templateDir);

        for (const fileName of files) {
            const path = resolve(templateDir, fileName);
            if (fileName === "header.jpg" || fileName === "header-dark.jpg") {
                this._headers.push({
                    filename: fileName,
                    content: readFileSync(path),
                    cid: fileName.replace(".jpg", "@padloc.app"),
                });
            } else if (fileName.endsWith(".html") || fileName.endsWith(".txt")) {
                this._templates.set(fileName, readFileSync(path, "utf-8"));
            }
        }
    }

    private _getMessageContent(message: Message<MessageData>) {
        const html = this._templates.get(`${message.template}.html`);
        const text = this._templates.get(`${message.template}.txt`);

        if (!html || !text) {
            throw new Err(ErrorCode.SERVER_ERROR, `Template not found: ${message.template}`);
        }

        // Custom template directories can still supply standalone documents.
        const layout = this._templates.get("layout.html");
        const document = layout ? layout.replace("{{ content }}", () => html) : html;
        const values = new Map<string, MessageContent[string]>(
            Object.entries({
                title: message.title,
                language: message.language,
                ...message.content,
                ...message.data,
            }).map(([name, value]) => [name.toLowerCase(), value] as const)
        );
        const escape = (value: string) =>
            value
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#39;");
        const render = (source: string, isHtml: boolean) =>
            source.replace(/{{\s*(\w+)\s*}}/g, (token, key: string) => {
                const name = key.toLowerCase();
                const value = values.get(name);
                if (value === undefined) return token;
                if (typeof value !== "string") {
                    return isHtml
                        ? formatTranslation(
                              escape(value.sentence),
                              value.emphasis.map((arg) => `<strong>${escape(arg)}</strong>`)
                          )
                        : formatTranslation(value.sentence, value.emphasis);
                }
                if (!isHtml) return value;
                return name === "geoipattributionhtml" ? dompurify.sanitize(value) : escape(value);
            });

        return {
            html: render(document, true),
            text: render(text, false),
            attachments: this._headers.filter(({ cid }) => document.includes(`cid:${cid}`)),
        };
    }

    async send<T extends MessageData>(email: string, message: Message<T>) {
        const content = this._getMessageContent(message);

        let opts = {
            from: this.config.from || this.config.user,
            to: email,
            subject: message.title,
            ...content,
        };

        await this._transporter.sendMail(opts);
    }
}
