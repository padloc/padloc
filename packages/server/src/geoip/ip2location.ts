import { GeoIP } from "@padloc/core/src/geoip";
import { Config, ConfigParam } from "@padloc/core/src/config";
import maxmind, { CityResponse } from "maxmind";
import { MaxMindGeoIP } from "./maxmind";

export class IP2LocationGeoIPConfig extends Config {
    @ConfigParam()
    dbPath = "./geoip/IP2LOCATION-LITE-DB11.MMDB";
}

/** Read an IP2Location MMDB database in the GeoLite2 City layout, such as IP2Location LITE DB11. */
export class IP2LocationGeoIP extends MaxMindGeoIP {
    constructor(
        readonly config: IP2LocationGeoIPConfig,
        attribution?: GeoIP["attribution"],
        open = maxmind.open<CityResponse>
    ) {
        super(config, attribution, open);
    }

    protected async _load(path?: string) {
        const reader = await super._load(path);
        if (!["geolite2-city", "geolite2-country"].includes(reader.metadata.databaseType.toLowerCase())) {
            throw new Error("Expected an IP2Location MMDB database in the GeoLite2 City or Country layout");
        }
        return reader;
    }
}
