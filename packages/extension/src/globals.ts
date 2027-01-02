import browser from "webextension-polyfill";
import { createView } from "./lib/view";

export const { isSidebar, extensionView } = createView(browser, window);
