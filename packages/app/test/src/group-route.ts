import { strict as assert } from "node:assert";
import { suite, test } from "mocha";
import { Group, Org } from "@padloc/core/src/org";
import { resolveGroupRoute } from "../../src/lib/group-route";

suite("Group routes", () => {
    const id = "40ec61a7-9809-4292-a3d3-012aab142e93";

    test("a legacy link resolves once and the ID follows a rename even if the name is reused", () => {
        const org = new Org();
        const name = "Design / R&D #1 %";
        const group = new Group({ id, name });
        org.groups = [group];
        const route = resolveGroupRoute(org, encodeURIComponent(name));
        assert.equal(route, id);
        group.name = "Research";
        org.groups.push(new Group({ id: "another", name }));
        assert.equal(org.getGroupById(route)?.name, "Research");
        assert.equal(resolveGroupRoute(org, route), id);
    });

    test("deleted IDs never select another group by name and invalid links return to the list", () => {
        const org = new Org();
        org.groups = [new Group({ id: "another", name: id })];
        assert.equal(resolveGroupRoute(org, id), undefined);
        assert.equal(resolveGroupRoute(org, "missing"), undefined);
        assert.equal(resolveGroupRoute(org, "%ZZ"), undefined);
        assert.equal(resolveGroupRoute(org, "new"), "new");
    });
});
