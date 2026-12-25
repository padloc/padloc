import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { resolve } from "path";
import {
    EmailAuthMessage,
    JoinOrgInviteMessage,
    ConfirmMembershipInviteMessage,
    JoinOrgInviteAcceptedMessage,
    JoinOrgInviteCompletedMessage,
    PlainMessage,
} from "@padloc/core/src/messenger";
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
});
