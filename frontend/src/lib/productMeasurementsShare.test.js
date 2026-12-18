import {
  measurementsShareFileName,
  measurementsShareList,
  measurementsShareMessage,
} from "./productMeasurementsShare";

describe("productMeasurementsShare", () => {
  const product = {
    name: "Calça Farda Mod. Novo E.B",
    sku: "02011",
    price: 200,
    measurements: [
      { name: " Cintura ", value: "82", unit: "cm" },
      { name: "Quadril", value: "98" },
      { name: "", value: "10", unit: "cm" },
      { name: "Gancho", value: "", unit: "cm" },
    ],
  };

  test("lista só medidas completas, com unidade padrão cm", () => {
    expect(measurementsShareList(product)).toEqual([
      { name: "Cintura", value: "82", unit: "cm" },
      { name: "Quadril", value: "98", unit: "cm" },
    ]);
    expect(measurementsShareList({})).toEqual([]);
    expect(measurementsShareList(null)).toEqual([]);
  });

  test("nome do arquivo e mensagem de compartilhamento", () => {
    expect(measurementsShareFileName(product)).toBe("medidas-02011-lokal-militar.jpg");
    expect(measurementsShareMessage(product)).toBe(
      "Medidas · Calça Farda Mod. Novo E.B · Lokal Militar",
    );
  });
});
