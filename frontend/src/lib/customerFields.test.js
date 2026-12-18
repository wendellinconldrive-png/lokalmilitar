import { buildCustomerAddress, customerAddressWithComplement, formatAddressComplement, formatCustomerCep, formatCustomerPhone, shouldAutoLookupCep, shouldCalculateDistance } from "./customerFields";

describe("customer registration field formatting", () => {
  test("formats CEP digits for display", () => {
    expect(formatCustomerCep("21745590")).toBe("21745-590");
  });

  test("formats mobile numbers with the Rio de Janeiro area code", () => {
    expect(formatCustomerPhone("21987654321")).toBe("(21) 98765-4321");
    expect(formatCustomerPhone("(21) 98765-4321")).toBe("(21) 98765-4321");
    expect(formatCustomerPhone("2122223333")).toBe("(21) 2222-3333");
  });

  test("composes the customer address with number and CEP", () => {
    expect(buildCustomerAddress({
      logradouro: "Rua Exemplo",
      bairro: "Centro",
      localidade: "Rio de Janeiro",
      uf: "RJ",
    }, "550", "21745590")).toBe("Rua Exemplo, 550, Centro, Rio de Janeiro - RJ, CEP 21745-590");
  });
});

describe("busca automática de CEP e distância", () => {
  test("dispara ao completar 8 dígitos, uma vez por CEP", () => {
    expect(shouldAutoLookupCep("2174559", null, null)).toBe(false);
    expect(shouldAutoLookupCep("21745590", null, null)).toBe(true);
    expect(shouldAutoLookupCep("21745-590", "21745590", null)).toBe(false);
    expect(shouldAutoLookupCep("21745590", null, "21745590")).toBe(false);
    expect(shouldAutoLookupCep("20000000", "21745590", null)).toBe(true);
  });

  test("recalcula ao editar endereço de cadastro existente", () => {
    const editing = { cep: "21745590", address_number: "550", address: "Rua A, 550" };
    expect(shouldCalculateDistance(editing, "21745590|550|Rua A, 550")).toBe(false);
    expect(shouldCalculateDistance({ ...editing, address: "Rua B, 550" }, "21745590|550|Rua A, 550")).toBe(true);
    expect(shouldCalculateDistance({ ...editing, address_number: "" }, "")).toBe(true); // sem número: rua/CEP aproximado, nunca km zerado
  });
});

describe("complemento de moradia", () => {
  test("apartamento com bloco e apto; casa; antigo sem tipo", () => {
    expect(formatAddressComplement({ housing_type: "APARTAMENTO", address_block: "B", address_apartment: "302" }))
      .toBe("Apartamento · Bloco B · Apto 302");
    expect(formatAddressComplement({ housing_type: "APARTAMENTO" })).toBe("Apartamento");
    expect(formatAddressComplement({ housing_type: "CASA" })).toBe("Casa");
    expect(formatAddressComplement({})).toBe("");
    expect(customerAddressWithComplement({ address: "Rua A, 10", housing_type: "CASA" })).toBe("Rua A, 10 · Casa");
  });
});
