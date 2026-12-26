import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { JSDOM } from "jsdom";
import JSZip from "jszip";
import { FieldType } from "@padloc/core/src/item";
import { readImport, csvColumns, mapCSV } from "../../src/lib/import";
import { asPBES2Container, asCSV } from "../../src/lib/export";

const url = "https://example.test";
const seed = "JBSWY3DPEHPK3PXP";
const otp = `otpauth://totp/Example?secret=${seed}`;
const read = (text: string, name = "export.csv") => readImport(new File([text], name));
const json = (data: unknown) => read(JSON.stringify(data), "export.json");
const archive = async (zip: JSZip, name = "export.zip") =>
    readImport(new File([await zip.generateAsync({ type: "arraybuffer" })], name));

suite("Password manager imports", () => {
    const logins: [string, string][] = [
        [
            "1password",
            `Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nExample,${url},alice,pw,${otp},0,0,"Work,Home",note`,
        ],
        [
            "bitwarden-csv",
            `folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,0,login,Example,note,ID: abc,0,${url},alice,pw,${seed}`,
        ],
        [
            "proton-csv",
            `type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,Example,${url},,alice,pw,note,${otp},1,2,Work`,
        ],
        [
            "dashlane",
            `username,username2,username3,title,password,note,url,category,otpUrl\nalice,,,Example,pw,note,${url},Work,${otp}`,
        ],
        ["lastpass", `url,username,password,totp,extra,name,grouping,fav\n${url},alice,pw,${seed},note,Example,Work,0`],
        ["lastpass", `url,username,password,extra,name,grouping,fav,totp\n${url},alice,pw,note,Example,Work,0,${seed}`],
        [
            "keepass",
            `Group,Title,Username,Password,URL,Notes,TOTP,Icon,Last Modified,Created\nWork,Example,alice,pw,${url},note,${otp},0,,`,
        ],
        ["icloud", `Title,URL,Username,Password,Notes,OTPAuth\nExample,${url},alice,pw,note,${otp}`],
        [
            "zoho",
            `Password Name,Password URL,SecretData,Notes,TOTP,Folder Name\nExample,${url},"SecretType:Web Account\nUser Name:alice\nPassword:pw\n",note,${otp},Work`,
        ],
        ["keeper-csv", `Work,Example,alice,pw,${url},note,,TFC:Keeper,${otp}`],
        ["enpass-csv", `Example,Username,alice,*Password,pw,Website,${url},One-time code,${otp},note`],
        ["chrome", `\ufeff"Name";"URL";"Password";"Username";"Note"\r\nExample;${url};pw;alice;note\r\n`],
        ["keepass", `"Account","Login Name","Password","Web Site","Comments"\nExample,alice,pw,${url},note`],
        [
            "nordpass",
            `name,url,username,password,note,cardnumber,folder,type\nExample,${url},alice,pw,note,,Work,password\nWork,,,,,,,folder`,
        ],
        [
            "roboform",
            `Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\nExample,${url},${url},alice,pw,note,Work,"User$,,,txt,alice","Pin$,,,pwd,0001"`,
        ],
        ["truekey", `kind,name,login,password,url,memo\nlogin,Example,alice,pw,${url},note`],
        ["remembear", `type,name,website,username,password,trash,notes\nLoginItem,Example,${url},alice,pw,false,note`],
        ["msecure", `Example,Web Logins,Work,note,URL|1|${url},Username|2|alice,Password|3|pw`],
        [
            "kaspersky",
            `Websites\n\nWebsite name: Example\nWebsite URL: ${url}\nLogin: alice\nPassword: pw\nComment: note\n---\n`,
        ],
    ];
    for (const [index, [format, source]] of logins.entries()) {
        test(`maps ${format} login (sample ${index + 1})`, async () => {
            const data = await read(source);
            assert.equal(data.format.value, format);
            assert.equal(data.items.length, 1);
            const [item] = data.items;
            assert.equal(item.name, "Example");
            const values = (type: FieldType) =>
                item.fields.filter((field) => field.type === type).map((field) => field.value);
            assert.deepEqual(values(FieldType.Username), ["alice"]);
            assert.equal(values(FieldType.Password)[0], "pw");
            assert.deepEqual(values(FieldType.Url), [url]);
            assert.deepEqual(values(FieldType.Note), ["note"]);
            if (source.includes(seed)) assert.deepEqual(values(FieldType.Totp), [seed]);
            if (source.includes("Work")) assert.ok(item.tags.includes("Work"));
        });
    }
    test("handles UTF-16 exports and rejects undecodable password bytes", async () => {
        const bytes = Buffer.from(
            "\ufeffname,url,username,password\r\nCafé,https://example.test,alice,päss",
            "utf16le"
        );
        const data = await readImport(new File([bytes], "windows.csv"));
        assert.equal(data.items[0].name, "Café");
        assert.equal(data.items[0].fields.find((f) => f.type === FieldType.Password)?.value, "päss");
        await assert.rejects(readImport(new File(["name,password\nExample,", new Uint8Array([0xff])], "bad.csv")));
    });
    test("NordPass imports additional URLs and concealed custom fields", async () => {
        const source = `name,url,additional_urls,username,password,cardnumber,folder,type,custom_fields
Example,${url},"[""https://other.test""]",alice,pw,,Work,password,"[{""label"":""Key"",""type"":""hidden"",""value"":""my key""}]"`;
        const {
            items: [item],
        } = await read(source);
        assert.deepEqual(
            item.fields.filter((f) => f.type === FieldType.Url).map((f) => f.value),
            [url, "https://other.test"]
        );
        const key = item.fields.find((f) => f.name === "Key");
        assert.equal(key?.type, FieldType.Password);
        assert.equal(key?.value, "my key");
    });
    test("Bitwarden ZIP ignores attachments and maps the card fields", async () => {
        const data = {
            encrypted: false,
            items: [
                { type: 3, name: "Example", card: { number: "0123", code: "012", expMonth: "4", expYear: "2030" } },
            ],
        };
        const { format, items } = await archive(
            new JSZip().file("data.json", JSON.stringify(data)).file("attachments/extra.json", "{}")
        );
        assert.equal(format.label, "Bitwarden / Vaultwarden (ZIP)");
        assert.deepEqual(
            items[0].fields.map((f) => [f.type, f.value]),
            [
                ["credit", "0123"],
                ["pin", "012"],
                ["month", "2030-04"],
            ]
        );
        await assert.rejects(archive(new JSZip().file("data.pgp", "encrypted")));
    });
    test("Firefox skips sync credentials", async () => {
        const data = await read(
            `url,username,password,httpRealm,formActionOrigin\nchrome://FirefoxAccounts,ignore,me,,\n${url},alice,x,,`
        );
        assert.equal(data.format.value, "firefox");
        assert.deepEqual(
            data.items.map((item) => item.name),
            ["example.test"]
        );
    });
    test("preserves exact quoted values, multiline notes and nonstandard OTP configurations", async () => {
        const uri = otp + "&digits=8";
        const {
            items: [item],
        } = await read(
            `Title,URL,Username,Password,Notes,OTPAuth\nExample,${url},alice,"  a,""b ","line 1\nline 2",${uri}`
        );
        assert.deepEqual(
            item.fields.slice(-3).map((f) => [f.type, f.value]),
            [
                ["password", '  a,"b '],
                ["note", "line 1\nline 2"],
                ["password", uri],
            ]
        );
    });
    test("LastPass structured secure notes preserve values containing colons", async () => {
        const {
            items: [item],
        } = await read(
            'url,username,password,extra,name,grouping,fav\nhttp://sn,,,"NoteType:Server\nPassword:key:part\nNotes:line\ntwo",Host,Work,0'
        );
        assert.deepEqual(
            item.fields.map((f) => [f.type, f.value]),
            [
                ["password", "key:part"],
                ["note", "line\ntwo"],
            ]
        );
    });
    test("manual mapping includes the first row and respects skipped fields", async () => {
        const { rows } = await read("First,alice,skip\nSecond,bob,ignore");
        const columns = csvColumns(rows!, false);
        columns[1].type = FieldType.Username;
        columns[2].type = "skip";
        const items = await mapCSV(rows!, columns, false);
        assert.deepEqual(
            items.map((item) => [item.name, ...item.fields.map((f) => f.value)]),
            [
                ["First", "alice"],
                ["Second", "bob"],
            ]
        );
    });
    test("distinguishes Bitwarden from Enpass and keeps all URLs and masked fields", async () => {
        const bw = await json({
            encrypted: false,
            folders: [{ id: "f", name: "Work" }],
            items: [
                {
                    name: "Example",
                    type: 1,
                    folderId: "f",
                    login: { uris: [{ uri: url }, { uri: url + "/login" }] },
                    fields: [{ type: 1, name: "Key", value: "private" }],
                },
            ],
        });
        assert.deepEqual(
            bw.items[0].fields.map((f) => f.type),
            ["url", "url", "password"]
        );
        assert.deepEqual(bw.items[0].tags, ["export", "Work"]);
        const enpass = await json({
            items: [
                {
                    title: "Example",
                    fields: [
                        { type: "text", sensitive: 1, label: "Secret", value: "private" },
                        { deleted: 1, value: "skip" },
                    ],
                },
            ],
        });
        assert.equal(enpass.format.value, "enpass");
        assert.deepEqual(
            enpass.items[0].fields.map((f) => f.type),
            ["password"]
        );
    });
    test("Keeper typed fields and nested card details", async () => {
        const {
            items: [item],
        } = await json({
            records: [
                {
                    title: "Example",
                    custom_fields: {
                        "$oneTimeCode::1": otp,
                        $paymentCard: { cardNumber: "1234", cardSecurityCode: "012" },
                    },
                },
            ],
        });
        assert.deepEqual(
            item.fields.map((f) => f.type),
            ["totp", "credit", "pin"]
        );
    });
    test("Proton Pass ZIP keeps vaults and custom fields and omits trash", async () => {
        const data = {
            vaults: {
                id: {
                    name: "Work",
                    items: [
                        {
                            state: 1,
                            data: {
                                type: "login",
                                metadata: { name: "Example" },
                                content: { itemUsername: "alice", urls: [url], totpUri: otp },
                                extraFields: [{ type: "hidden", fieldName: "Key", data: { content: "private" } }],
                            },
                        },
                        { state: 2 },
                    ],
                },
            },
        };
        const { items } = await archive(new JSZip().file("data.json", JSON.stringify(data)));
        assert.equal(items.length, 1);
        assert.deepEqual(items[0].tags, ["Work"]);
        assert.deepEqual(
            items[0].fields.map((f) => f.type),
            ["username", "url", "totp", "password"]
        );
    });
    test("Dashlane ZIP combines recognized CSV tables", async () => {
        const zip = new JSZip()
            .file("credentials.csv", logins.find(([name]) => name === "dashlane")![1])
            .file("securenotes.csv", "title,note\nNote,Hello")
            .file("other.txt", "ignored");
        assert.deepEqual(
            (await archive(zip)).items.map((item) => item.name),
            ["Example", "Note"]
        );
    });
    test("1Password archive keeps concealed values masked", async () => {
        const item = {
            overview: { title: "Example" },
            details: { loginFields: [], sections: [{ fields: [{ title: "Key", value: { concealed: "private" } }] }] },
        };
        const accounts = [{ attrs: { name: "Account" }, vaults: [{ attrs: { name: "Vault" }, items: [{ item }] }] }];
        const zip = new JSZip().file("export.attributes", "{}").file("export.data", JSON.stringify({ accounts }));
        const data = await archive(zip, "test.1pux");
        assert.equal(data.items[0].fields[0].type, FieldType.Password);
    });
    test("Padloc CSV and encrypted backup round trips", async () => {
        const { items } = await read(logins[0][1]);
        const { rows, format } = await read(await asCSV(items));
        assert.equal(format.value, "csv");
        const [mapped] = await mapCSV(rows!, csvColumns(rows!, true), true);
        assert.equal(mapped.fields.find((f) => f.type === FieldType.Totp)?.value, seed);
        const { unlock } = await read(await asPBES2Container(items, "test"), "backup.pbes2");
        await assert.rejects(unlock!("wrong"));
        const [restored] = await unlock!("test");
        assert.equal(restored.id, items[0].id);
    });
    test("rejects malformed, encrypted, empty and unrelated files", async () => {
        for (const text of [
            '{"items":[{"name":"unrelated"}]}',
            '{"encrypted":true,"items":[]}',
            "",
            "\0abc",
            'a,b\nx,"incomplete',
        ]) {
            await assert.rejects(read(text));
        }
    });
    test("XML sources extract active entries, not history or templates", async () => {
        const window = new JSDOM().window;
        globalThis.DOMParser = window.DOMParser;
        try {
            for (const source of [
                "<KeePassFile><Root><Group><Entry><String><Key>Password</Key><Value>pw</Value></String><History><Entry/></History></Entry></Group></Root></KeePassFile>",
                "<passwordsafe><entry><password>pw</password></entry></passwordsafe>",
                '<database><card template="true"/><card><field type="password">pw</field></card></database>',
                '<root><Database><Logins><Login ID="1" Password="pw"/></Logins><Accounts><Account><LoginLinks><Login SourceLoginID="1"/></LoginLinks></Account></Accounts></Database></root>',
            ]) {
                const { items } = await read(source, "data.xml");
                assert.equal(items.length, 1);
                assert.deepEqual(
                    items[0].fields.map((f) => [f.type, f.value]),
                    [["password", "pw"]]
                );
            }
        } finally {
            Reflect.deleteProperty(globalThis, "DOMParser");
            window.close();
        }
    });
});
