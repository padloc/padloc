import { translate as $l } from "@padloc/locale/src/translate";

// Keep feedback independent of the selected account and the values written.
export function fillWarning(result: "partial" | "changed") {
    return result === "partial"
        ? {
              title: $l("Auto-Fill Incomplete"),
              message: $l("Only part of the form was filled. Check the page before continuing."),
          }
        : {
              title: $l("Couldn’t Auto-Fill"),
              message: $l("Check the page and your connection, then try again."),
          };
}
