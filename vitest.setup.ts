import "@testing-library/jest-dom/vitest";

// IndexedDB for the data-layer tests: Dexie captures `indexedDB` when its
// module first loads, so the fake must exist before any test module imports
// a repository (setup files run first).
import "fake-indexeddb/auto";

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});
