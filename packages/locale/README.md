# Padloc Localization Package

This package contains shared translations for the Padloc app and transactional
emails, along with word lists and localization tools.

## How To Contribute

### Translations

One of the easiest ways to contribute to this project is to help create or
improve translations in your language. Translations are stored as simple
[JSON](https://www.json.org/) files in the following format:

```json
[
    [
        "Hello World", // Original text in English
        "Hallo Welt" // Translation
    ],
    [
        "{0} times {1} makes {2}", // Original text with placeholders
        "{0} mal {1} ergibt {2}" // Translation with placeholders
    ]
]
```

Find your language in the [translations directory](res/translations/) and edit
the second string in each pair. Keep the English key unchanged and preserve all
numbered placeholders. You can reorder them to suit the translation.

For a new language, copy the [template](res/translations/_template.json) to
`xx.json` using the lowercase language code. The app loads catalogs based on the
device locale. Register the catalog in [messenger.ts](../core/src/messenger.ts)
to enable it for email too, and add a rendering case to the
[email tests](../server/test/transactional-emails.ts).

[Locale matching](src/translate.ts) maps Norwegian `no` to Bokmål (`nb.json`).
Simplified Chinese uses `zh.json`. Traditional Chinese uses the legacy `tw.json`
catalog for `zh-Hant`, `zh-TW`, `zh-HK` and `zh-MO`.

Run `npm run locale:extract` from the repository root to update the template and
catalogs after changing English source strings.

### Word Lists

Word lists are used to generate random passphrases from a list of commonly used
words from a given language. You can find all existing word lists
[here](packages/locale/res/wordlists/).
