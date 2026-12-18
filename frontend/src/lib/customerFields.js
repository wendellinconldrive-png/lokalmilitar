export const digitsOnly = (value) => String(value || "").replace(/\D/g, "");

export const formatCustomerCep = (value) => {
  const digits = digitsOnly(value).slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
};

export const formatCustomerPhone = (value) => {
  const raw = String(value || "");
  let digits = digitsOnly(value);
  if (digits.startsWith("55") && digits.length >= 12) digits = digits.slice(2);
  if (digits.startsWith("21") && (digits.length >= 10 || /^\s*\(21\)/.test(raw))) digits = digits.slice(2);
  if (digits.length === 8) return `(21) ${digits.slice(0, 4)}-${digits.slice(4)}`;
  digits = digits.slice(0, 9);
  if (!digits) return "";
  return `(21) ${digits.slice(0, 5)}${digits.length > 5 ? `-${digits.slice(5)}` : ""}`;
};

export const buildCustomerAddress = (details, number, cep) => {
  const street = [details.logradouro, number].filter(Boolean).join(", ");
  const locality = [details.localidade, details.uf].filter(Boolean).join(" - ");
  return [street, details.bairro, locality, `CEP ${formatCustomerCep(cep)}`].filter(Boolean).join(", ");
};

// Busca automática: dispara ao completar 8 dígitos, uma vez por CEP.
export const shouldAutoLookupCep = (cep, lastLookedUpCep, pendingCep) => {
  const digits = digitsOnly(cep);
  return digits.length === 8 && digits !== digitsOnly(lastLookedUpCep) && digits !== digitsOnly(pendingCep);
};

// Chave do cálculo de distância: muda quando CEP/número/endereço muda,
// inclusive ao editar um cadastro existente.
export const distanceKey = ({ cep, address_number: number, address }) =>
  [digitsOnly(cep), String(number || "").trim(), String(address || "").trim()].join("|");

export const shouldCalculateDistance = (editing, lastCalculatedKey) => {
  const cep = digitsOnly(editing?.cep);
  // Sem número também calcula: rua/CEP aproximado, nunca km zerado.
  if (cep.length !== 8) return false;
  if (!String(editing?.address || "").trim()) return false;
  return distanceKey(editing) !== lastCalculatedKey;
};

// Complemento de moradia para exibição na entrega. Não entra no endereço
// geocodificado nem na distância.
export const formatAddressComplement = (customer) => {
  if (!customer) return "";
  if (customer.housing_type === "APARTAMENTO") {
    const parts = [
      customer.address_block ? `Bloco ${customer.address_block}` : "",
      customer.address_apartment ? `Apto ${customer.address_apartment}` : "",
    ].filter(Boolean);
    return parts.length ? `Apartamento · ${parts.join(" · ")}` : "Apartamento";
  }
  if (customer.housing_type === "CASA") return "Casa";
  return "";
};

export const customerAddressWithComplement = (customer) => {
  const complement = formatAddressComplement(customer);
  return [customer?.address, complement].filter(Boolean).join(" · ");
};
