import {
  clearOfflineData, enqueueWrite, isNetworkFailure, listQueueForUser,
  optimisticResponse, processQueue, queueableWrite, readSnapshot,
  retryConflict, saveSnapshot,
} from "./offline";

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("lokal_user", JSON.stringify({ id: "u1", name: "Wendel" }));
  await clearOfflineData();
});

describe("fila offline", () => {
  test("só escritas essenciais entram na fila", () => {
    expect(queueableWrite("post", "/orders")).toBeTruthy();
    expect(queueableWrite("put", "/orders/abc")).toBeTruthy();
    expect(queueableWrite("post", "/stock_movements/reconcile")).toBeTruthy();
    expect(queueableWrite("post", "/customers/distance")).toBeNull();
    expect(queueableWrite("post", "/orders/delivery-route")).toBeNull();
    expect(queueableWrite("post", "/auth/login")).toBeNull();
    expect(queueableWrite("delete", "/orders/abc")).toBeNull();
  });

  test("503 e sem resposta são falha de rede; 409 não", () => {
    expect(isNetworkFailure({})).toBe(true);
    expect(isNetworkFailure({ response: { status: 503 } })).toBe(true);
    expect(isNetworkFailure({ response: { status: 409 } })).toBe(false);
    expect(isNetworkFailure({ response: { status: 422 } })).toBe(false);
  });

  test("enfileira com idempotency key do formulário e resposta otimista", async () => {
    const item = await enqueueWrite({
      method: "post", url: "/orders",
      payload: { customer_name: "Cliente", items: [] },
      headers: { "Idempotency-Key": "chave-do-formulario" },
    });
    expect(item.idempotencyKey).toBe("chave-do-formulario");
    expect(item.userId).toBe("u1");
    const response = optimisticResponse(item);
    expect(response.data.offline_pending).toBe(true);
    expect(response.data.number).toBe("offline");
    expect(await listQueueForUser()).toHaveLength(1);
  });

  test("sincroniza em ordem e só remove após sucesso", async () => {
    await enqueueWrite({ method: "post", url: "/orders", payload: { n: 1 } });
    await enqueueWrite({ method: "post", url: "/stock_movements", payload: { n: 2 } });
    const sent = [];
    const result = await processQueue(async (item) => { sent.push(item.payload.n); });
    expect(sent).toEqual([1, 2]);
    expect(result.sent).toBe(2);
    expect(await listQueueForUser()).toHaveLength(0);
  });

  test("rede cai no meio: para e mantém o restante na fila", async () => {
    await enqueueWrite({ method: "post", url: "/orders", payload: { n: 1 } });
    await enqueueWrite({ method: "post", url: "/orders", payload: { n: 2 } });
    let calls = 0;
    const result = await processQueue(async () => {
      calls += 1;
      if (calls === 2) throw { response: { status: 503 } };
    });
    expect(result.sent).toBe(1);
    const remaining = await listQueueForUser();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].status).toBe("pending");
  });

  test("recusa do servidor vira conflito visível e não trava os demais", async () => {
    const bad = await enqueueWrite({ method: "post", url: "/stock_movements", payload: { n: 1 } });
    await enqueueWrite({ method: "post", url: "/orders", payload: { n: 2 } });
    const result = await processQueue(async (item) => {
      if (item.id === bad.id) {
        throw { response: { status: 409, data: { detail: "Estoque insuficiente" } } };
      }
    });
    expect(result).toMatchObject({ sent: 1, conflicts: 1 });
    const items = await listQueueForUser();
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("conflict");
    expect(items[0].error).toContain("Estoque insuficiente");
    // Resolver: tentar de novo volta para pendente e sincroniza.
    await retryConflict(bad.id);
    const retry = await processQueue(async () => {});
    expect(retry.sent).toBe(1);
    expect(await listQueueForUser()).toHaveLength(0);
  });

  test("fila de outro usuário não sincroniza nem aparece", async () => {
    await enqueueWrite({ method: "post", url: "/orders", payload: { n: 1 } });
    localStorage.setItem("lokal_user", JSON.stringify({ id: "u2" }));
    expect(await listQueueForUser()).toHaveLength(0);
    const result = await processQueue(async () => { throw new Error("não deveria enviar"); });
    expect(result.sent).toBe(0);
  });
});

describe("snapshot de leitura", () => {
  test("grava e lê listagem essencial, escopado por usuário", async () => {
    await saveSnapshot("/products", [{ id: "p1" }]);
    const snapshot = await readSnapshot("/products");
    expect(snapshot.data).toEqual([{ id: "p1" }]);
    expect(snapshot.at).toBeGreaterThan(0);
    localStorage.setItem("lokal_user", JSON.stringify({ id: "u2" }));
    expect(await readSnapshot("/products")).toBeNull();
  });

  test("endpoint fora da lista essencial não vira snapshot", async () => {
    await saveSnapshot("/customers/cep/21750330", { logradouro: "Rua X" });
    expect(await readSnapshot("/customers/cep/21750330")).toBeNull();
  });
});
