const loadLanguagePromises = new Map<string, Promise<string>>();
const languages = new Map<string, Map<string, string>>();
let defaultLanguage = "en";

export function setDefaultLanguage(lang: string) {
    defaultLanguage = lang;
}

export function getDefaultLanguage() {
    return defaultLanguage;
}

export async function loadLanguage(lang: string, setDefault = true): Promise<void> {
    const resolved = await loadCatalog(/^zh-(tw|hant)(-|$)/i.test(lang) ? "tw" : lang.toLowerCase());
    if (setDefault) {
        defaultLanguage = resolved;
    }
}

function loadCatalog(lang: string): Promise<string> {
    const cached = loadLanguagePromises.get(lang);
    if (cached) {
        return cached;
    }

    const promise = (async () => {
        try {
            const { default: items } = await import(`../res/translations/${lang}.json`);

            languages.set(lang, new Map<string, string>(items));

            return lang;
        } catch (e) {
            const dashIndex = lang.lastIndexOf("-");
            if (dashIndex !== -1) {
                return loadCatalog(lang.substring(0, dashIndex));
            } else {
                throw e;
            }
        }
    })();

    loadLanguagePromises.set(lang, promise);

    return promise;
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
    const res = (lang && lang.get(msg)) || msg;

    // Substitute once so arguments containing dollar signs or placeholders stay literal.
    return res.replace(/\{(\d+)\}/g, (placeholder, index) => fmtArgs[index] ?? placeholder);
}

/** Mark a message for extraction without translating it until the client receives it. */
export function $msg(message: string): string {
    return message;
}

export { translate as $l };
