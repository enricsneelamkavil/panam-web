import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "./logger";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("logger", () => {
  it("writes to the console at the matching level", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    logger.info("app ready", { route: "/today" });
    logger.warn("slow query", { ms: 120 });

    expect(info).toHaveBeenCalledWith("[panam:info] app ready", { route: "/today" });
    expect(warn).toHaveBeenCalledWith("[panam:warn] slow query", { ms: 120 });
  });

  it("never reaches the network", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("logger must not call fetch");
    });
    vi.spyOn(console, "info").mockImplementation(() => {});

    logger.info("check", { ok: true });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
