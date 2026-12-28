import { assert } from "chai";
import { suite, test } from "mocha";
import { MembershipEdits } from "../../src/lib/membership-edits";

suite("Membership edits", () => {
    function setup() {
        const space = { current: ["Design"], available: ["Design", "Engineering"] };
        const edits = new MembershipEdits(
            () => space.current,
            () => space.available
        );
        return { space, edits };
    }

    test("directory changes are visible even before the next state notification", () => {
        const { space, edits } = setup();
        space.current = ["Engineering"];
        assert.sameMembers([...edits.selected], ["Engineering"]);
        assert.isFalse(edits.hasChanges);
        edits.reconcile();
        assert.isFalse(edits.hasChanges);
    });

    test("unrelated directory changes survive editing and canceling", () => {
        const { space, edits } = setup();
        edits.set("Design", false);
        space.current.push("Engineering");
        edits.reconcile();
        assert.isTrue(edits.hasChanges);
        assert.sameMembers([...edits.selected], ["Engineering"]);
        edits.clear();
        assert.sameMembers([...edits.selected], ["Design", "Engineering"]);
        assert.isFalse(edits.hasChanges);
    });

    test("a matching sync or save retires the edit so later changes can take effect", () => {
        const { space, edits } = setup();
        edits.set("Engineering", true);
        space.current.push("Engineering");
        edits.reconcile();
        assert.isFalse(edits.hasChanges);
        space.current = [];
        edits.reconcile();
        assert.isEmpty([...edits.selected]);
    });

    test("enabling directory management drops only edits that became read-only", () => {
        const { space, edits } = setup();
        edits.set("Design", false);
        edits.set("Engineering", true);
        space.available = ["Engineering"];
        edits.reconcile();
        assert.sameMembers([...edits.selected], ["Design", "Engineering"]);
        assert.isTrue(edits.hasChanges);
        space.available = [];
        edits.reconcile();
        assert.sameMembers([...edits.selected], ["Design"]);
        assert.isFalse(edits.hasChanges);
    });

    test("reversing a local edit or deleting its target clears the warning", () => {
        const { space, edits } = setup();
        edits.set("Design", false);
        edits.set("Design", true);
        assert.isFalse(edits.hasChanges);
        edits.set("Engineering", true);
        space.available = ["Design"];
        edits.reconcile();
        assert.isFalse(edits.hasChanges);
        assert.sameMembers([...edits.selected], ["Design"]);
    });
});
