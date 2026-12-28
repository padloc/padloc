import { GeoIPConfig } from "../src/config";
import { strict as assert } from "assert";
import { suite, test } from "mocha";
import { mkdtemp, writeFile, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { Reader, CityResponse } from "maxmind";
import { IP2LocationGeoIP, IP2LocationGeoIPConfig } from "../src/geoip/ip2location";

suite("IP2Location GeoIP MMDB", () => {
    const location = { country: "United States of America", city: "Mountain View" };
    const record = {
        country: { names: { en: "United States of America" } },
        city: { names: { en: "Mountain View" } },
    };
    const reader = (databaseType: string) =>
        ({ metadata: { databaseType, ipVersion: 6 }, get: () => record } as unknown as Reader<CityResponse>);

    async function fixture(run: (config: IP2LocationGeoIPConfig) => Promise<void>) {
        const dir = await mkdtemp(join(tmpdir(), "padloc-ip2location-test-"));
        const config = new IP2LocationGeoIPConfig();
        config.dbPath = join(dir, "IP2LOCATION-LITE-DB11.MMDB");
        try {
            await run(config);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }

    test("defaults to the IP2Location LITE DB11 file name and reads its settings", () => {
        assert.equal(new IP2LocationGeoIPConfig().dbPath, "./geoip/IP2LOCATION-LITE-DB11.MMDB");
        const config = new GeoIPConfig().fromEnv(
            { PL_GEOIP_BACKEND: "ip2location", PL_GEOIP_IP2LOCATION_DB_PATH: "/geoip/IP2LOCATION-LITE-DB11.MMDB" },
            "PL_GEOIP_"
        );
        assert.equal(config.backend, "ip2location");
        assert.equal(config.ip2location?.dbPath, "/geoip/IP2LOCATION-LITE-DB11.MMDB");
    });

    for (const provider of ["GeoLite2-City", "GeoLite2-Country"]) {
        test(`reads IP2Location databases with the ${provider} layout`, () =>
            fixture(async (config) => {
                await writeFile(config.dbPath, "placeholder");
                const lookup = await new IP2LocationGeoIP(config, undefined, async () => reader(provider)).start();
                assert.deepEqual(await lookup.getLocation("8.8.8.8"), location);
                assert.deepEqual(await lookup.getLocation("2001:4860:4860::8888"), location);
                for (const ip of ["invalid", "127.0.0.1", "::1"]) {
                    assert.equal(await lookup.getLocation(ip), null);
                }
            }));
    }

    test("leaves locations unavailable for another database layout or a missing file", () =>
        fixture(async (config) => {
            assert.equal(await (await new IP2LocationGeoIP(config).start()).getLocation("8.8.8.8"), null);
            await writeFile(config.dbPath, "placeholder");
            assert.equal(
                await (
                    await new IP2LocationGeoIP(config, undefined, async () => reader("DBIP-City-Lite")).start()
                ).getLocation("8.8.8.8"),
                null
            );
        }));
});
