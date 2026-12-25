import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { resolve } from "path";
import {
    emailLanguage,
    MessageContent,
    EmailAuthMessage,
    JoinOrgInviteMessage,
    ConfirmMembershipInviteMessage,
    JoinOrgInviteAcceptedMessage,
    JoinOrgInviteCompletedMessage,
    PlainMessage,
    FailedLoginAttemptMessage,
    NewLoginMessage,
} from "@padloc/core/src/messenger";
import { getDefaultLanguage, setDefaultLanguage } from "@padloc/locale/src/translate";
import { SMTPConfig, SMTPSender } from "../src/email/smtp";

suite("Transactional email", () => {
    const sender = new SMTPSender(new SMTPConfig({ templateDir: resolve(__dirname, "../../../assets/email") }));
    const orgName = "Design & <Research>";
    const url = "https://example.org/invite?a=1&b=2";
    const invite = { orgName, invitedBy: "Jo", acceptInviteUrl: url };

    for (const message of [
        new JoinOrgInviteMessage(invite),
        new ConfirmMembershipInviteMessage(invite),
        new JoinOrgInviteAcceptedMessage({ orgName, invitee: "Sam", confirmMemberUrl: url }),
        new JoinOrgInviteCompletedMessage({ orgName, openAppUrl: url }),
    ]) {
        test(`renders the Space and action in ${message.template}`, () => {
            const { html, text } = sender["_getMessageContent"](message);
            assert.ok(html.includes('href="https://example.org/invite?a=1&amp;b=2"'));
            assert.ok(html.includes("Design &amp; &lt;Research&gt;"));
            assert.ok(text.includes(orgName));
            assert.ok(text.includes(url));
            assert.doesNotMatch(html + text, /{{/);
        });
    }

    test("includes both inline headers and preserves leading zeros in the verification code", () => {
        const { html, text, attachments } = sender["_getMessageContent"](
            new EmailAuthMessage({ code: "001234", requestId: "ab123456" })
        );
        assert.match(html, /prefers-color-scheme: dark/);
        assert.equal(attachments.length, 2);
        for (const cid of ["header@padloc.app", "header-dark@padloc.app"]) {
            assert.ok(attachments.find((image) => image.cid === cid)?.content.length);
            assert.ok(html.includes(`src="cid:${cid}"`));
        }
        for (const part of [html, text]) {
            assert.ok(part.includes("001234"));
            assert.ok(part.includes("ab123456"));
        }
        assert.equal(text.match(/\d{6}/)?.[0], "001234");
    });

    test("preserves literal diagnostics without rendering markup or expanding replacements", () => {
        const message = "Failure\n<a> $& {{ title }}";
        const { html, text } = sender["_getMessageContent"](new PlainMessage({ message }));
        assert.ok(text.includes(message));
        assert.ok(html.includes("Failure\n&lt;a&gt; $&amp; {{ title }}"));
    });

    const login = { location: "Berlin", clientUrl: "https://example.org/", geoipAttribution: { text: "Example" } };
    for (const [message, subject, heading] of [
        [
            new EmailAuthMessage({ code: "001234", requestId: "fa720c3a" }, "de-AT"),
            "E-Mail-Bestätigung",
            "Bestätige deine E-Mail-Adresse",
        ],
        [new JoinOrgInviteMessage(invite, "de"), "eingeladen", "Du bist zu einem Space eingeladen"],
        [new ConfirmMembershipInviteMessage(invite, "de"), "Bestätige", "Bestätige deine Mitgliedschaft"],
        [
            new JoinOrgInviteAcceptedMessage({ orgName, invitee: "Sam", confirmMemberUrl: url }, "de"),
            "angenommen",
            "Einladung angenommen",
        ],
        [new JoinOrgInviteCompletedMessage({ orgName, openAppUrl: url }, "de"), "beigetreten", "Du bist „"],
        [new NewLoginMessage(login, "de"), "Neue Anmeldung", "Neue Anmeldung bei deinem Konto"],
        [new FailedLoginAttemptMessage(login, "de"), "Fehlgeschlagener", "Fehlgeschlagene Anmeldeversuche"],
    ] as const) {
        test(`localizes the subject and both parts of ${message.template}`, () => {
            const { html, text } = sender["_getMessageContent"](message);
            assert.ok(message.title.includes(subject));
            assert.ok(html.includes('lang="de"'));
            assert.ok(html.includes(heading));
            assert.ok(text.startsWith(heading));
            assert.doesNotMatch(html + text + message.title, /{{|\{\d+\}/);
            if (message.template.includes("login")) {
                for (const part of [html, text]) {
                    assert.ok(part.includes("Anmeldungen verwalten"));
                    assert.ok(part.includes("IP-Adresse"));
                }
            }
        });
    }

    for (const [locale, language, action] of [
        ["cs-CZ", "cs", "Zobrazit pozvánku"],
        ["da-DK", "da", "Vis invitation"],
        ["de-CH", "de", "Einladung ansehen"],
        ["el-GR", "el", "Προβολή πρόσκλησης"],
        ["es-MX", "es", "Ver invitación"],
        ["fi-FI", "fi", "Näytä kutsu"],
        ["fr-CA", "fr", "Voir l’invitation"],
        ["it-IT", "it", "Vedi invito"],
        ["ja-JP", "ja", "招待を見る"],
        ["ko-KR", "ko", "초대 보기"],
        ["mk-MK", "mk", "Види ја поканата"],
        ["nb-NO", "nb", "Vis invitasjon"],
        ["nl-BE", "nl", "Uitnodiging bekijken"],
        ["pl-PL", "pl", "Zobacz zaproszenie"],
        ["pt_BR", "pt", "Ver convite"],
        ["ru-RU", "ru", "Посмотреть приглашение"],
        ["sv-SE", "sv", "Visa inbjudan"],
        ["tr-TR", "tr", "Daveti görüntüle"],
        ["uk-UA", "uk", "Переглянути запрошення"],
        ["zh-CN", "zh-Hans", "查看邀请"],
        ["zh-Hant-TW", "zh-Hant", "查看邀請"],
    ]) {
        test(`renders all user emails for ${locale} without falling back to English`, () => {
            const examples = (lang: string) => [
                new JoinOrgInviteMessage(invite, lang),
                new ConfirmMembershipInviteMessage(invite, lang),
                new JoinOrgInviteAcceptedMessage({ orgName, invitee: "Sam", confirmMemberUrl: url }, lang),
                new JoinOrgInviteCompletedMessage({ orgName, openAppUrl: url }, lang),
                new EmailAuthMessage({ code: "001234", requestId: "fa720c3a" }, lang),
                new NewLoginMessage(login, lang),
                new FailedLoginAttemptMessage(login, lang),
            ];
            const english = examples("en");
            for (const [index, message] of examples(locale).entries()) {
                const { html, text } = sender["_getMessageContent"](message);
                assert.ok(html.includes(`lang="${language}"`));
                assert.notEqual(message.title, english[index].title);
                assert.doesNotMatch(html + text + message.title, /{{|\{\d+\}/);
                const source: MessageContent = english[index].content;
                for (const [field, value] of Object.entries(message.content)) {
                    assert.notDeepEqual(value, source[field], `${message.template}.${field}`);
                }
                if (message instanceof JoinOrgInviteMessage) {
                    assert.ok(html.includes(action) && text.includes(action));
                    assert.ok(text.includes(orgName) && text.includes(invite.invitedBy));
                }
            }
        });
    }

    test("resolves Chinese scripts and Norwegian Bokmål aliases", () => {
        for (const locale of ["zh-TW", "zh_HK", "zh-MO", "zh-Hant", "zh-Hant-CN", "tw"])
            assert.equal(emailLanguage(locale), "zh-Hant");
        for (const locale of ["zh", "zh-CN", "zh_SG", "zh-Hans", "zh-Hans-TW"])
            assert.equal(emailLanguage(locale), "zh-Hans");
        for (const locale of ["no", "no-NO", "nb"]) assert.equal(emailLanguage(locale), "nb");
        for (const locale of ["nn-NO", "constructor", "", undefined]) assert.equal(emailLanguage(locale), "en");
    });

    test("keeps languages isolated and falls back to English for unsupported locales", () => {
        const previous = getDefaultLanguage();
        try {
            const data = { code: "012345", requestId: "test" };
            const german = new EmailAuthMessage(data, "DE-ch");
            const english = new EmailAuthMessage(data, "ar-EG");
            setDefaultLanguage("de");
            assert.match(english.title, /Email Verification/);
            assert.match(sender["_getMessageContent"](english).html, /lang="en"/);
            setDefaultLanguage("en");
            assert.match(sender["_getMessageContent"](german).text, /Anfrage-ID test/);
            assert.equal(getDefaultLanguage(), "en");
        } finally {
            setDefaultLanguage(previous);
        }
    });

    test("does not interpret names as markup, format strings or template tokens", () => {
        const invitedBy = "Jo <b> $& {1} {{ orgName }}";
        const message = new JoinOrgInviteMessage({ ...invite, invitedBy }, "de");
        const { html, text } = sender["_getMessageContent"](message);
        assert.ok(message.title.includes(invitedBy));
        assert.ok(text.includes(invitedBy));
        assert.ok(html.includes("<strong>Jo &lt;b&gt; $&amp; {1} {{ orgName }}</strong>"));
        assert.ok(html.includes("<strong>Design &amp; &lt;Research&gt;</strong>"));
    });
});
