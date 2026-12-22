import {
  enterLandscapeSignature,
  exitLandscapeSignature,
} from "./signatureOrientation";

const fakeEnv = ({ fullscreenFails = false, lockFails = false } = {}) => {
  const calls = [];
  const doc = {
    fullscreenElement: null,
    exitFullscreen: jest.fn(async () => {
      calls.push("exitFullscreen");
      doc.fullscreenElement = null;
    }),
  };
  const element = {
    requestFullscreen: jest.fn(async () => {
      calls.push("requestFullscreen");
      if (fullscreenFails) throw new Error("recusado");
      doc.fullscreenElement = element;
    }),
  };
  const screenObject = {
    orientation: {
      lock: jest.fn(async (orientation) => {
        calls.push(`lock:${orientation}`);
        if (lockFails) throw new Error("recusado");
      }),
      unlock: jest.fn(() => calls.push("unlock")),
    },
  };
  return { calls, doc, element, screenObject };
};

describe("enterLandscapeSignature", () => {
  test("pede tela cheia antes de travar em paisagem (Android/Chrome)", async () => {
    const { calls, doc, element, screenObject } = fakeEnv();
    const result = await enterLandscapeSignature(element, {
      document: doc,
      screen: screenObject,
    });
    expect(result).toEqual({ fullscreen: true, locked: true });
    expect(calls).toEqual(["requestFullscreen", "lock:landscape"]);
  });

  test("pede tela cheia uma vez só, sem opções (abertura rápida)", async () => {
    const { element, doc, screenObject } = fakeEnv();
    await enterLandscapeSignature(element, {
      document: doc,
      screen: screenObject,
    });
    expect(element.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(element.requestFullscreen).toHaveBeenCalledWith();
  });

  test("sem tela cheia ainda tenta a trava e não quebra (fallback)", async () => {
    const { doc, element, screenObject } = fakeEnv({
      fullscreenFails: true,
      lockFails: true,
    });
    const result = await enterLandscapeSignature(element, {
      document: doc,
      screen: screenObject,
    });
    expect(result).toEqual({ fullscreen: false, locked: false });
    expect(element.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(screenObject.orientation.lock).toHaveBeenCalledWith("landscape");
  });

  test("sem elemento nem orientação, devolve fallback sem lançar", async () => {
    await expect(
      enterLandscapeSignature(null, { document: {}, screen: {} }),
    ).resolves.toEqual({ fullscreen: false, locked: false });
  });
});

describe("exitLandscapeSignature", () => {
  test("destrava a orientação e sai da tela cheia", async () => {
    const { calls, doc, element, screenObject } = fakeEnv();
    doc.fullscreenElement = element;
    await exitLandscapeSignature({ document: doc, screen: screenObject });
    expect(calls).toEqual(["unlock", "exitFullscreen"]);
  });

  test("sem tela cheia aberta, só destrava e não lança", async () => {
    const { calls, doc, screenObject } = fakeEnv();
    await exitLandscapeSignature({ document: doc, screen: screenObject });
    expect(calls).toEqual(["unlock"]);
  });
});
