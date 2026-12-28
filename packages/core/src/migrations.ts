import { Err, ErrorCode } from "./error";

export interface Migration {
    from: string;
    to: string;
    transforms: {
        [kind: string]: {
            up: (inp: any, kind?: string) => any;
            down: (inp: any, kind?: string) => any;
        };
    };
}

// Schema versions are independent of app releases. The baseline remains
// supported even when there are no migrations to apply.
export const EARLIEST_VERSION = "4.0.0";
export const MIGRATIONS: Migration[] = [];
export const VERSIONS = [EARLIEST_VERSION, ...MIGRATIONS.map((m) => m.to)];
export const LATEST_VERSION = VERSIONS[VERSIONS.length - 1];

function norm(version: string = EARLIEST_VERSION): string {
    return version
        .split(".")
        .map((part) => part.padStart(3, "0"))
        .join();
}

export function upgrade(kind: string, raw: any, version: string = LATEST_VERSION): any {
    if (!raw.version) {
        raw.version = EARLIEST_VERSION;
    }
    if (raw.version === LATEST_VERSION) return raw;

    if (norm(raw.version) < norm(EARLIEST_VERSION)) {
        throw new Err(
            ErrorCode.UNSUPPORTED_VERSION,
            "This data was saved with an unsupported older version of Padloc."
        );
    }
    if (norm(raw.version) > norm(LATEST_VERSION)) {
        throw new Err(
            ErrorCode.UNSUPPORTED_VERSION,
            "An object could not be decoded because it was encoded with a newer version of Padloc. " +
                "Please update to the latest version to fix this problem!"
        );
    }

    const targetVersion = [...VERSIONS].reverse().find((v) => norm(v) <= norm(version)) || EARLIEST_VERSION;
    const closestVersion = VERSIONS.find((v) => norm(v) > norm(raw.version)) || LATEST_VERSION;
    const migrateToVersion = norm(closestVersion) < norm(targetVersion) ? closestVersion : targetVersion;
    const migration = MIGRATIONS.find((m) => m.to === migrateToVersion && m.to !== raw.version);

    if (!migration) {
        return raw;
    }

    let transform = migration.transforms["all"];
    raw = transform ? transform.up(raw, kind) : raw;
    transform = migration.transforms[kind];
    raw = transform ? transform.up(raw, kind) : raw;
    raw.version = migration.to;
    return upgrade(kind, raw, version);
}

export function downgrade(kind: string, raw: any, version: string = LATEST_VERSION): any {
    if (!raw.version) {
        raw.version = LATEST_VERSION;
    }
    if (raw.version === EARLIEST_VERSION) return raw;

    const targetVersion = [...VERSIONS].reverse().find((v) => norm(v) <= norm(version)) || EARLIEST_VERSION;
    const closestVersion = [...VERSIONS].reverse().find((v) => norm(v) < norm(raw.version)) || EARLIEST_VERSION;
    const migrateToVersion = norm(closestVersion) > norm(targetVersion) ? closestVersion : targetVersion;
    const migration = MIGRATIONS.find((m) => m.from === migrateToVersion && m.from !== raw.version);

    if (!migration) {
        return raw;
    }

    let transform = migration.transforms[kind];
    raw = transform ? transform.down(raw, kind) : raw;
    transform = migration.transforms["all"];
    raw = transform ? transform.down(raw, kind) : raw;
    raw.version = migration.from;
    return downgrade(kind, raw, version);
}
