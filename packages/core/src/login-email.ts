// Only a single email address can be offered for an email-only step.
// Keep this check dependency-free so isolated content scripts can recheck at write time.
export function isLoginEmail(value: string | undefined) {
    return (
        typeof value === "string" &&
        /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i.test(
            value
        )
    );
}
