# Padloc Localization Package

This package contains shared translations for the Padloc app and transactional
emails, along with word lists and localization tools.

## Reporting translation issues

Please [open an issue](https://github.com/padloc/padloc/issues/new) for missing
or incorrect translations. Include the language, where the text appears and your
suggested wording. See the
[translation guidelines](https://github.com/padloc/padloc/issues/248#issuecomment-8078607757)
for details.

## Adding translatable messages

Use `$l("Hello, {0}!", name)` when the UI renders or a dialog opens. The device
language may still be loading when a module is imported. Keep the English key
literal so the extractor can find it.

Wrap static RPC error messages in `serverMessage()` from
[error.ts](../core/src/error.ts). The server sends the English key unchanged and
the client translates it. Transactional emails use a separate translator for
each recipient.

Run `npm run locale:extract` from the repository root after changing source
strings. Each entry in the [catalogs](res/translations/) pairs an English key
with its translation. Preserve numbered placeholders, which can be reordered as
needed. In messages rendered by `formatInline`, keep `**emphasis**` and
`[link text]` around the corresponding translated words. The app supplies link
destinations and actions.

## Adding a language

Copy the [template](res/translations/_template.json) to `xx.json` using the
lowercase language code. Add a lazy date locale loader in
[util.ts](../app/src/lib/util.ts), register the catalog in
[messenger.ts](../core/src/messenger.ts) and add a rendering case to the
[email tests](../server/test/transactional-emails.ts).

[Locale matching](src/translate.ts) maps Norwegian `no` to Bokmål (`nb.json`).
Simplified Chinese uses `zh.json`. Traditional Chinese uses the legacy `tw.json`
catalog for `zh-Hant`, `zh-TW`, `zh-HK` and `zh-MO`.

## Word Lists

Padloc uses [word lists](res/wordlists/) to generate random passphrases.
