import type { Settings } from "@padloc/core/src/app";
import { translate as $l, formatTranslation, getDefaultLanguage } from "@padloc/locale/src/translate";
import type { Locale } from "date-fns";
import DOMPurify from "dompurify";
import { html, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

// Parse only the translated template. Values must stay literal, even if they contain markers.
export function formatInline(
    message: string,
    { values = [], link }: { values?: string[]; link?: (label: string) => TemplateResult } = {}
) {
    const fill = (text: string) => formatTranslation(text, values);
    return message.split(/(\*\*[^*]+\*\*|\[[^\]]+\])/g).map((part, index) => {
        if (index % 2 === 0) {
            return fill(part);
        }
        if (part.startsWith("**")) {
            return html`<strong>${fill(part.slice(2, -2))}</strong>`;
        }
        return link ? link(fill(part.slice(1, -1))) : fill(part);
    });
}

const loaded: Map<string, Promise<any>> = new Map<string, Promise<any>>();
export function loadScript(src: string, global?: string): Promise<any> {
    if (loaded.has(src)) {
        return loaded.get(src)!;
    }

    const s = document.createElement("script");
    s.src = src;
    s.type = "text/javascript";
    const p = new Promise((resolve, reject) => {
        s.onload = () => resolve(global ? (window as unknown as Record<string, unknown>)[global] : undefined);
        s.onerror = (e: any) => reject(e);
        document.head.appendChild(s);
    });

    loaded.set(src, p);
    return p;
}

const dateLocaleLoaders = new Map<string, () => Promise<{ default: Locale }>>([
    ["cs", () => import("date-fns/locale/cs")],
    ["da", () => import("date-fns/locale/da")],
    ["de", () => import("date-fns/locale/de")],
    ["el", () => import("date-fns/locale/el")],
    ["es", () => import("date-fns/locale/es")],
    ["fi", () => import("date-fns/locale/fi")],
    ["fr", () => import("date-fns/locale/fr")],
    ["it", () => import("date-fns/locale/it")],
    ["ja", () => import("date-fns/locale/ja")],
    ["ko", () => import("date-fns/locale/ko")],
    ["mk", () => import("date-fns/locale/mk")],
    ["nb", () => import("date-fns/locale/nb")],
    ["nl", () => import("date-fns/locale/nl")],
    ["pl", () => import("date-fns/locale/pl")],
    ["pt", () => import("date-fns/locale/pt")],
    ["ru", () => import("date-fns/locale/ru")],
    ["sv", () => import("date-fns/locale/sv")],
    ["tr", () => import("date-fns/locale/tr")],
    ["tw", () => import("date-fns/locale/zh-TW")],
    ["uk", () => import("date-fns/locale/uk")],
    ["zh", () => import("date-fns/locale/zh-CN")],
]);

export async function formatDateFromNow(date: Date | string | number, addSuffix = true) {
    const [{ formatDistanceToNow }, locale] = await Promise.all([
        import(/* webpackChunkName: "date-fns" */ "date-fns"),
        dateLocaleLoaders
            .get(getDefaultLanguage())?.()
            .catch(() => undefined),
    ]);
    return formatDistanceToNow(new Date(date), { addSuffix, locale: locale?.default });
}

export function formatTheme(theme: Settings["theme"]) {
    switch (theme) {
        case "light":
            return $l("Light");
        case "dark":
            return $l("Dark");
        case "auto":
            return $l("System");
    }
}

export function formatDate(date: Date | string | number) {
    return new Intl.DateTimeFormat().format(new Date(date));
}

export function formatDateTime(date: Date | string | number) {
    return new Intl.DateTimeFormat(undefined, {
        dateStyle: "short",
        timeStyle: "medium",
    } as any).format(new Date(date));
}

export async function passwordStrength(pwd: string): Promise<{ score: number }> {
    // @ts-ignore
    const { default: zxcvbn } = await import(/* webpackChunkName: "zxcvbn" */ "zxcvbn");
    return zxcvbn(pwd);
}

export function toggleAttribute(el: Element, attr: string, on: boolean) {
    if (on) {
        el.setAttribute(attr, "");
    } else {
        el.removeAttribute(attr);
    }
}

export function mediaType(mimeType: string) {
    const match = mimeType.match(/(.*)\/(.*)/);
    const [, type, subtype] = match || ["", "", ""];

    switch (type) {
        case "video":
            return "video";
        case "audio":
            return "audio";
        case "image":
            return "image";
        case "text":
            switch (subtype) {
                case "csv":
                // return "csv";
                case "plain":
                    return "text";
                default:
                    return "code";
            }
        case "application":
            switch (subtype) {
                case "pdf":
                    return "pdf";
                case "json":
                    return "code";
                case "pkcs8":
                case "pkcs10":
                case "pkix-cert":
                case "pkix-crl":
                case "pkcs7-mime":
                case "x-x509-ca-cert":
                case "x-x509-user-cert":
                case "x-pkcs12":
                case "x-pkcs7-certificates":
                case "x-pkcs7-mime":
                case "x-pkcs7-crl":
                case "x-pem-file":
                case "x-pkcs12":
                case "x-pkcs7-certreqresp":
                    return "certificate";
                case "zip":
                case "x-7z-compressed":
                case "x-freearc":
                case "x-bzip":
                case "x-bzip2":
                case "java-archive":
                case "x-rar-compressed":
                case "x-tar":
                    return "archive";
            }
        default:
            return "";
    }
}

export function fileIcon(mimeType: string) {
    const mType = mediaType(mimeType);
    return mType ? `file-${mType}` : "file";
}

export function fileSize(size: number = 0) {
    return size < 1e6 ? Math.ceil(size / 10) / 100 + " KB" : Math.ceil(size / 10000) / 100 + " MB";
}

export function mask(value: string): string {
    return value && value.replace(/[^\n]/g, "\u2022");
}

export function isTouch(): boolean {
    return window.matchMedia("(hover: none)").matches;
}

export function openPopup(
    url = "",
    {
        name = "_blank",
        width = 500,
        height = 800,
    }: {
        url?: string;
        name?: string;
        width?: number;
        height?: number;
    } = {}
): Window | null {
    const { outerHeight, outerWidth, screenX, screenY } = window;
    const top = outerHeight / 2 + screenY - height / 2;
    const left = outerWidth / 2 + screenX - width / 2;
    return window.open(
        url,
        name,
        `toolbar=0,scrollbars=1,status=1,resizable=1,location=1,menuBar=0,width=${width},height=${height},top=${top},left=${left}`
    );
}

export function highlightJson(json: string) {
    // Replace &, < and > with html entities
    json = json.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    json = json.replace(
        /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
        function (match) {
            var cls = "number";
            if (/^"/.test(match)) {
                if (/:$/.test(match)) {
                    cls = "key";
                } else {
                    cls = "string";
                }
            } else if (/true|false/.test(match)) {
                cls = "boolean";
            } else if (/null/.test(match)) {
                cls = "null";
            }
            return '<span class="' + cls + '">' + DOMPurify.sanitize(match) + "</span>";
        }
    );

    return html`${unsafeHTML(json)}`;
}

export function selectFile() {
    return new Promise<File | null>((resolve) => {
        const input = document.createElement("input");
        input.style.opacity = "0";
        input.style.position = "absolute";
        input.type = "file";
        input.addEventListener("cancel", () => resolve(null), { once: true });
        document.body.appendChild(input);
        input.addEventListener(
            "change",
            () => {
                resolve(input.files?.[0] || null);
            },
            { once: true }
        );
        input.click();
        document.body.removeChild(input);
    });
}
