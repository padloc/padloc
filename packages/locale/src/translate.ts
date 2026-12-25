const loadLanguagePromises = new Map<string, Promise<string>>();
const languages = new Map<string, Map<string, string>>();
let defaultLanguage = "en";

export function setDefaultLanguage(lang: string) {
    defaultLanguage = lang;
}

export function getDefaultLanguage() {
    return defaultLanguage;
}

/** Map Norwegian and Chinese variants to their shared app and email catalogs. */
export function catalogLocale(locale: string) {
    const tag = locale.toLowerCase().replace(/_/g, "-");
    const [language, variant] = tag.split("-");
    if (language === "no") return "nb";
    if (language === "zh") return ["hant", "tw", "hk", "mo"].includes(variant) ? "tw" : "zh";
    return tag;
}

// Cache the resolved catalog, not the caller's choice of default language.
function loadCatalog(lang: string): Promise<string> {
    const cached = loadLanguagePromises.get(lang);
    if (cached) return cached;

    const promise = (async () => {
        if (lang === "en") return lang;
        try {
            const { default: items } = await import(`../res/translations/${lang}.json`);
            languages.set(lang, new Map<string, string>(items));
            return lang;
        } catch (e) {
            const dashIndex = lang.lastIndexOf("-");
            if (dashIndex === -1) throw e;
            return loadCatalog(lang.substring(0, dashIndex));
        }
    })();
    loadLanguagePromises.set(lang, promise);
    return promise;
}

export async function loadLanguage(lang: string, setDefault = true): Promise<void> {
    const resolved = await loadCatalog(catalogLocale(lang));
    if (setDefault) defaultLanguage = resolved;
}

/**
 * Resolves a given locale string to the approprivate available language
 */
export function resolveLanguage(locale: string, supportedLanguages: { [lang: string]: any }): string {
    const localeParts = locale.toLowerCase().split("-");

    while (localeParts.length) {
        const l = localeParts.join("-");
        if (supportedLanguages[l]) {
            return l;
        }

        localeParts.pop();
    }

    return Object.keys(supportedLanguages)[0];
}

/** Substitute each argument once, keeping user-provided dollar signs and placeholders literal. */
export function formatTranslation(message: string, args: string[]) {
    return message.replace(/\{(\d+)\}/g, (token, index) => args[Number(index)] ?? token);
}

/** A translator bound to one catalog, independent of the application's current language. */
export function createTranslator(entries: string[][] = []) {
    const catalog = new Map(entries.map(([source, translation]) => [source, translation] as const));
    return (message: string, ...args: string[]) => formatTranslation(catalog.get(message) || message, args);
}

/**
 * Translate `msg` into the current language. The message can contain simple numbered
 * placeholders that are substituted after translation with the corresponding arguments
 * passed after `msg`. E.g:
 *
 * ```ts
 * translate("Hello! My name is {0}. I am from {1}. How are you?", name, country);
 * ```
 */
export function translate(msg: string, ...fmtArgs: string[]) {
    // Choose translations for current language
    const lang = languages.get(defaultLanguage);

    // Look up translation. If no translation is found, use the original message.
    let res = (lang && lang.get(msg)) || msg;

    // Replace placeholders with function arguments
    for (let i = 0; i < fmtArgs.length; i++) {
        res = res.replace(new RegExp(`\\{${i}\\}`, "g"), fmtArgs[i]);
    }

    return res;
}

export { translate as $l };
