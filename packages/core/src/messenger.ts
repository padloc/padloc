import cs from "@padloc/locale/res/translations/cs.json";
import da from "@padloc/locale/res/translations/da.json";
import de from "@padloc/locale/res/translations/de.json";
import el from "@padloc/locale/res/translations/el.json";
import es from "@padloc/locale/res/translations/es.json";
import fi from "@padloc/locale/res/translations/fi.json";
import fr from "@padloc/locale/res/translations/fr.json";
import it from "@padloc/locale/res/translations/it.json";
import ja from "@padloc/locale/res/translations/ja.json";
import ko from "@padloc/locale/res/translations/ko.json";
import mk from "@padloc/locale/res/translations/mk.json";
import nb from "@padloc/locale/res/translations/nb.json";
import nl from "@padloc/locale/res/translations/nl.json";
import pl from "@padloc/locale/res/translations/pl.json";
import pt from "@padloc/locale/res/translations/pt.json";
import ru from "@padloc/locale/res/translations/ru.json";
import sv from "@padloc/locale/res/translations/sv.json";
import tr from "@padloc/locale/res/translations/tr.json";
import tw from "@padloc/locale/res/translations/tw.json";
import uk from "@padloc/locale/res/translations/uk.json";
import zh from "@padloc/locale/res/translations/zh.json";
import { catalogLocale, createTranslator } from "@padloc/locale/src/translate";
import { removeTrailingSlash } from "./util";
import { GeoIP } from "./geoip";

export type MessageData = { [param: string]: string };

const translators = {
    en: createTranslator(),
    cs: createTranslator(cs),
    da: createTranslator(da),
    de: createTranslator(de),
    el: createTranslator(el),
    es: createTranslator(es),
    fi: createTranslator(fi),
    fr: createTranslator(fr),
    it: createTranslator(it),
    ja: createTranslator(ja),
    ko: createTranslator(ko),
    mk: createTranslator(mk),
    nb: createTranslator(nb),
    nl: createTranslator(nl),
    pl: createTranslator(pl),
    pt: createTranslator(pt),
    ru: createTranslator(ru),
    sv: createTranslator(sv),
    tr: createTranslator(tr),
    uk: createTranslator(uk),
    "zh-Hans": createTranslator(zh),
    "zh-Hant": createTranslator(tw),
};

export function emailLanguage(locale?: string): keyof typeof translators {
    if (typeof locale !== "string") return "en";
    const [language] = catalogLocale(locale).split("-");
    if (language === "zh") return "zh-Hans";
    if (language === "tw") return "zh-Hant";
    return Object.prototype.hasOwnProperty.call(translators, language) ? (language as keyof typeof translators) : "en";
}

export function emailTranslator(locale?: string) {
    return translators[emailLanguage(locale)];
}

// Only the interpolated values in these sentences are emphasized in HTML.
export type MessageContent = Record<string, string | { sentence: string; emphasis: string[] }>;

export abstract class Message<T extends MessageData> {
    abstract readonly template: string;
    abstract get title(): string;
    get content(): MessageContent {
        return {};
    }

    readonly language: keyof typeof translators;
    protected readonly translate;

    constructor(public readonly data: T, locale?: string) {
        this.language = emailLanguage(locale);
        this.translate = translators[this.language];
    }
}

export class EmailAuthMessage extends Message<{ code: string; requestId: string }> {
    template = "email-auth";

    get title() {
        const $l = this.translate;
        const appName = process.env.PL_APP_NAME;
        return (appName ? appName + " " : "") + $l("Email Verification (Request ID: {0})", this.data.requestId);
    }

    get content() {
        const $l = this.translate;
        return {
            heading: $l("Verify your email"),
            intro: $l("Enter this code in Padloc to verify your email address."),
            requestLabel: $l("Request ID"),
            warning: $l(
                "If you didn’t request this code, you can ignore this email. Never share your code with anyone."
            ),
        };
    }
}

abstract class OrgInviteMessage extends Message<{ orgName: string; invitedBy: string; acceptInviteUrl: string }> {
    get instructions() {
        const $l = this.translate;
        return $l("You’ll need the confirmation code sent separately by the Space owner.");
    }
}

export class JoinOrgInviteMessage extends OrgInviteMessage {
    template = "join-org-invite";

    get title() {
        const $l = this.translate;
        return $l(
            '{0} invited you to join the {1} Space "{2}"',
            this.data.invitedBy,
            process.env.PL_APP_NAME || "Padloc",
            this.data.orgName
        );
    }

    get content() {
        const $l = this.translate;
        return {
            heading: $l("You’re invited to a Space"),
            intro: {
                sentence: $l("{0} invited you to join {1} on Padloc."),
                emphasis: [this.data.invitedBy, this.data.orgName],
            },
            instructions: this.instructions,
            action: $l("View Invite"),
        };
    }
}

export class ConfirmMembershipInviteMessage extends OrgInviteMessage {
    template = "confirm-org-member-invite";

    get title() {
        const $l = this.translate;
        return $l(
            'Confirm your membership in the {0} Space "{1}"',
            process.env.PL_APP_NAME || "Padloc",
            this.data.orgName
        );
    }

    get content() {
        const $l = this.translate;
        return {
            heading: $l("Confirm your membership"),
            intro: {
                sentence: $l("{0} asked you to confirm your membership in the Padloc Space {1}."),
                emphasis: [this.data.invitedBy, this.data.orgName],
            },
            instructions: this.instructions,
            action: $l("Confirm Membership"),
        };
    }
}

export class JoinOrgInviteAcceptedMessage extends Message<{
    orgName: string;
    invitee: string;
    confirmMemberUrl: string;
}> {
    template = "join-org-invite-accepted";

    get title() {
        const $l = this.translate;
        return $l("{0} has accepted your invite!", this.data.invitee);
    }

    get content() {
        const $l = this.translate;
        return {
            heading: $l("Invite accepted"),
            intro: {
                sentence: $l("{0} accepted your invite to join {1}."),
                emphasis: [this.data.invitee, this.data.orgName],
            },
            instructions: $l(
                "Check their details in Padloc and confirm their membership to give them access to the Space."
            ),
            action: $l("Review Membership"),
        };
    }
}

export class JoinOrgInviteCompletedMessage extends Message<{ orgName: string; openAppUrl: string }> {
    template = "join-org-invite-completed";

    get title() {
        const $l = this.translate;
        return $l("You have successfully joined {0} on {1}!", this.data.orgName, process.env.PL_APP_NAME || "Padloc");
    }

    get content() {
        const $l = this.translate;
        return {
            heading: $l("You’ve joined {0}", this.data.orgName),
            intro: $l("Open Padloc to see the vaults shared with you."),
            action: $l("Open Padloc"),
        };
    }
}

abstract class LoginNotificationMessage extends Message<{
    location: string;
    manageLoginsUrl: string;
    geoipAttribution: string;
    geoipAttributionHtml: string;
}> {
    constructor(
        {
            location,
            clientUrl,
            geoipAttribution,
        }: {
            location: string;
            clientUrl: string;
            geoipAttribution?: GeoIP["attribution"];
        },
        locale?: string
    ) {
        const $l = emailTranslator(locale);
        const text = geoipAttribution?.text.trim() || "";
        const url = geoipAttribution?.url;
        const escape = (value: string) =>
            value.replace(
                /[&<>"']/g,
                (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!)
            );
        const accuracy = $l("IP-based locations are approximate and may be inaccurate.");
        super(
            {
                location,
                manageLoginsUrl: `${removeTrailingSlash(clientUrl)}/settings/security`,
                geoipAttribution: text ? `${text}${url ? ` (${url})` : ""}. ${accuracy}` : "",
                geoipAttributionHtml: text
                    ? `${url ? `<a href="${escape(url)}">${escape(text)}</a>` : escape(text)}. ${escape(accuracy)}`
                    : "",
            },
            locale
        );
    }

    get content() {
        const $l = this.translate;
        return {
            reassurance: $l("If this was you, no action is needed."),
            instructions: $l(
                "Open Settings → Security in Padloc. End any sessions you don’t recognize and remove unfamiliar trusted devices."
            ),
            action: $l("Manage Logins"),
        };
    }
}

export class FailedLoginAttemptMessage extends LoginNotificationMessage {
    template = "failed-login-attempt";

    get title() {
        const $l = this.translate;
        const appName = process.env.PL_APP_NAME;
        return (appName ? appName + " " : "") + $l("Failed Login Attempt from {0}", this.data.location);
    }

    get content() {
        const $l = this.translate;
        return {
            ...super.content,
            heading: $l("Failed login attempts"),
            intro: $l(
                "Someone tried to sign in to your Padloc account several times from {0}. These attempts failed.",
                this.data.location
            ),
            trustedDevice: $l("If this device was trusted, Padloc automatically removed it from your trusted devices."),
            warning: $l("Don’t recognize these attempts?"),
        };
    }
}

export class NewLoginMessage extends LoginNotificationMessage {
    template = "new-login";

    get title() {
        const $l = this.translate;
        const appName = process.env.PL_APP_NAME;
        return (appName ? appName + " " : "") + $l("New Login from {0}", this.data.location);
    }

    get content() {
        const $l = this.translate;
        return {
            ...super.content,
            heading: $l("New login to your account"),
            intro: $l("Someone signed in to your Padloc account from {0}.", this.data.location),
            warning: $l("Don’t recognize this login?"),
            passwordAdvice: $l("Then change your master password."),
        };
    }
}

export class PlainMessage extends Message<{ message: string }> {
    template = "plain";

    get title() {
        return "Padloc Error Notification";
    }
}

/**
 * Generic interface for sending messages to users
 */
export interface Messenger {
    /**
     * Sends a message to a given address
     */
    send<T extends MessageData>(addr: string, msg: Message<T>): Promise<void>;
}

/**
 * Stub implementation of the [[Messenger]] interface.  Simply stores messages
 * in memory. Useful for testing purposes.
 */
export class StubMessenger implements Messenger {
    /**
     * An array of messages passed to the [[send]] method. Sorted from
     * most recent to oldest.
     */
    messages: { recipient: string; message: Message<any> }[] = [];

    async send<T extends MessageData>(recipient: string, message: Message<T>) {
        this.messages.unshift({ recipient, message });
    }

    /**
     * Returns the most recent message sent to `addr`.
     */
    lastMessage(addr: string): Message<any> | null {
        const msg = this.messages.find(({ recipient }) => recipient === addr);
        return msg ? msg.message : null;
    }
}

export class ConsoleMessenger implements Messenger {
    async send(recipient: string, message: Message<any>) {
        console.log(`Message sent to ${recipient}: ${JSON.stringify(message.data)}`);
    }
}
