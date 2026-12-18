import {
  DEFAULT_SCREENSAVER,
  normalizeScreensaver,
  shouldActivateScreensaver,
} from "./screensaver";

describe("screensaver idle timer", () => {
  it("defaults to enabled with 5 minutes and validates the options", () => {
    expect(normalizeScreensaver(null)).toEqual(DEFAULT_SCREENSAVER);
    expect(normalizeScreensaver({ enabled: false, minutes: 10 })).toEqual({ enabled: false, minutes: 10 });
    expect(normalizeScreensaver({ enabled: true, minutes: 7 })).toEqual({ enabled: true, minutes: 5 });
    expect(normalizeScreensaver({ minutes: "15" })).toEqual({ enabled: true, minutes: 15 });
  });

  it("activates only after the configured idle time", () => {
    const start = 1_000_000;
    const base = { screensaver: { enabled: true, minutes: 5 }, lastActivityAt: start };
    expect(shouldActivateScreensaver({ ...base, now: start + 4 * 60_000 })).toBe(false);
    expect(shouldActivateScreensaver({ ...base, now: start + 5 * 60_000 })).toBe(true);
  });

  it("never activates when disabled or blocked (signature, print, modal)", () => {
    const start = 0;
    const now = 60 * 60_000;
    expect(shouldActivateScreensaver({
      screensaver: { enabled: false, minutes: 1 }, lastActivityAt: start, now,
    })).toBe(false);
    expect(shouldActivateScreensaver({
      screensaver: { enabled: true, minutes: 1 }, lastActivityAt: start, now, blocked: true,
    })).toBe(false);
  });
});
