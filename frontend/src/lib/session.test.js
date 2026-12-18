import { isNetworkFailure } from "./offline";
import {
  LEGACY_CLEANUP_FLAG, dismissSplash, optimisticUser, readSavedUser,
  runLegacyCleanupOnce, withSessionTimeout,
} from "./session";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = "";
  document.documentElement.style.overflow = "";
  document.body.style.overflow = "";
});

describe("sessão sem travar o splash", () => {
  test("entrada otimista só com token + usuário salvo", () => {
    const saved = { id: "u1", name: "Wendel" };
    expect(optimisticUser({ token: "t", savedUser: saved })).toBe(saved);
    expect(optimisticUser({ token: null, savedUser: saved })).toBeNull();
    expect(optimisticUser({ token: "t", savedUser: null })).toBeNull();
  });

  test("lê o usuário salvo sem apagá-lo", () => {
    localStorage.setItem("lokal_user", JSON.stringify({ id: "u1", name: "Wendel" }));
    expect(readSavedUser()?.id).toBe("u1");
    expect(localStorage.getItem("lokal_user")).toContain("u1");
  });

  test("rede pendurada vira falha de rede no timeout (cai para offline)", async () => {
    jest.useFakeTimers();
    const hanging = new Promise(() => {});
    const guarded = withSessionTimeout(hanging, 8000);
    const assertion = guarded.then(
      () => { throw new Error("deveria ter estourado o timeout"); },
      (error) => expect(isNetworkFailure(error)).toBe(true),
    );
    jest.advanceTimersByTime(8000);
    await assertion;
    jest.useRealTimers();
  });

  test("resposta rápida passa pelo timeout sem alteração", async () => {
    await expect(withSessionTimeout(Promise.resolve("ok"), 8000)).resolves.toBe("ok");
  });
});

describe("limpeza legada", () => {
  test("roda uma única vez e preserva o lokal_user entre aberturas", async () => {
    localStorage.setItem("lokal_user", JSON.stringify({ id: "u1" }));
    const cleanup = jest.fn(async () => {});
    await expect(runLegacyCleanupOnce(cleanup)).resolves.toBe(true);
    await expect(runLegacyCleanupOnce(cleanup)).resolves.toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(LEGACY_CLEANUP_FLAG)).toBe("true");
    expect(JSON.parse(localStorage.getItem("lokal_user")).id).toBe("u1");
  });
});

describe("dispensa do splash", () => {
  test("remove o nó, restaura a rolagem e é idempotente", () => {
    document.body.innerHTML = '<div id="lm-splash">Carregando…</div><div id="root">app</div>';
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    expect(dismissSplash()).toBe(true);
    expect(document.getElementById("lm-splash")).toBeNull();
    expect(document.documentElement.style.overflow).toBe("visible");
    expect(document.body.style.overflow).toBe("visible");
    expect(dismissSplash()).toBe(false);
  });
});
