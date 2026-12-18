import React, { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  buildCustomerAddress,
  digitsOnly,
  distanceKey,
  formatCustomerCep,
  shouldAutoLookupCep,
  shouldCalculateDistance,
} from "@/lib/customerFields";
import { toast } from "sonner";

export default function CustomerAddressFields({ editing, setEditing, showHousing = false }) {
  const cep = digitsOnly(editing.cep);
  // Ao editar um cadastro existente, o CEP já é o consultado: não busca de
  // novo ao abrir, mas qualquer mudança de CEP/endereço recalcula.
  const [cepLookup, setCepLookup] = useState(() => (cep.length === 8 ? cep : null));
  const [baseAddress, setBaseAddress] = useState(null);
  const [locatedAddress, setLocatedAddress] = useState("");
  const [routeKm, setRouteKm] = useState(null);
  const [loadingCep, setLoadingCep] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const cepRequest = useRef(0);
  const pendingCep = useRef(null);
  const baseFetchDone = useRef(false);
  const distanceRequest = useRef(0);
  const lastDistanceKey = useRef(
    editing.distance_km ? distanceKey(editing) : "",
  );

  const lookupCep = async (value) => {
    const normalizedCep = digitsOnly(value);
    if (normalizedCep.length !== 8) {
      toast.error("Informe um CEP válido com 8 dígitos");
      return;
    }
    if (pendingCep.current === normalizedCep) return;
    const requestId = ++cepRequest.current;
    pendingCep.current = normalizedCep;
    setLoadingCep(true);
    try {
      const { data } = await api.get(`/customers/cep/${normalizedCep}`);
      if (requestId !== cepRequest.current) return;
      setBaseAddress(data);
      setCepLookup(normalizedCep);
      setEditing((current) => ({
        ...current,
        cep: normalizedCep,
        address: buildCustomerAddress(data, current.address_number, normalizedCep),
      }));
    } catch (error) {
      if (requestId === cepRequest.current) {
        toast.error(error.response?.data?.detail || "Não foi possível consultar o CEP");
      }
    } finally {
      if (requestId === cepRequest.current) {
        pendingCep.current = null;
        setLoadingCep(false);
      }
    }
  };

  // Busca automática ao completar os 8 dígitos (com respiro para digitação).
  useEffect(() => {
    if (!shouldAutoLookupCep(cep, cepLookup, pendingCep.current)) return undefined;
    const timer = setTimeout(() => lookupCep(cep), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cep, cepLookup]);

  // Cadastro existente: busca as partes do CEP em silêncio (sem mexer no
  // endereço salvo) para a distância usar a consulta estruturada.
  useEffect(() => {
    if (baseFetchDone.current || cep.length !== 8 || baseAddress) return;
    baseFetchDone.current = true;
    api.get(`/customers/cep/${cep}`).then(({ data }) => setBaseAddress(data)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Distância depósito → endereço → depósito; recalcula quando CEP, número
  // ou endereço mudam, inclusive em cadastro existente editado à mão.
  useEffect(() => {
    if (!shouldCalculateDistance(editing, lastDistanceKey.current)) return undefined;
    const key = distanceKey(editing);
    const requestId = ++distanceRequest.current;
    const timer = setTimeout(async () => {
      setCalculating(true);
      try {
        const { data } = await api.post("/customers/distance", {
          address: editing.address,
          cep,
          logradouro: baseAddress?.logradouro || null,
          bairro: baseAddress?.bairro || null,
          localidade: baseAddress?.localidade || null,
          uf: baseAddress?.uf || null,
          address_number: editing.address_number || null,
        });
        if (requestId !== distanceRequest.current) return;
        lastDistanceKey.current = key;
        setLocatedAddress(data.located_address || "");
        setRouteKm(data);
        setEditing((current) => ({
          ...current,
          distance_km: data.distance_km,
          round_trip_km: data.round_trip_km,
        }));
      } catch (error) {
        if (requestId === distanceRequest.current) {
          toast.error(error.response?.data?.detail || "Não foi possível calcular a distância");
        }
      } finally {
        if (requestId === distanceRequest.current) setCalculating(false);
      }
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing.cep, editing.address_number, editing.address, baseAddress]);

  const changeCep = (value) => {
    // Não apaga endereço nem distância a cada tecla: só troca o CEP e a
    // busca automática atualiza o endereço quando completar 8 dígitos.
    const normalizedCep = digitsOnly(value).slice(0, 8);
    if (normalizedCep !== cepLookup) setBaseAddress(null);
    setEditing((current) => ({ ...current, cep: normalizedCep }));
  };

  const changeNumber = (value) => {
    setEditing((current) => ({
      ...current,
      address_number: value,
      address: baseAddress ? buildCustomerAddress(baseAddress, value, cep) : current.address,
    }));
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="text-[11px] font-mono text-neutral-500">
          <div>CEP</div>
          <div className="flex gap-2 mt-1">
            <input
              className="crud-input"
              aria-label="CEP"
              inputMode="numeric"
              placeholder="00000-000"
              value={formatCustomerCep(cep)}
              onChange={(event) => changeCep(event.target.value)}
              data-testid="field-cep"
            />
            <button type="button" className="lm-btn lm-btn-outline whitespace-nowrap" disabled={loadingCep} onClick={() => lookupCep(cep)}>
              {loadingCep ? "Buscando..." : "Buscar CEP"}
            </button>
          </div>
        </div>
        <div className="text-[11px] font-mono text-neutral-500">
          <div>Número do endereço</div>
          <input
            className="crud-input mt-1"
            aria-label="Número do endereço"
            value={editing.address_number ?? ""}
            onChange={(event) => changeNumber(event.target.value)}
            data-testid="field-address_number"
          />
        </div>
      </div>
      <div className="block text-[11px] font-mono text-neutral-500">
        <div>Endereço preenchido pelo CEP</div>
        <input
          className="crud-input mt-1"
          aria-label="Endereço preenchido pelo CEP"
          value={editing.address ?? ""}
          onChange={(event) => setEditing((current) => ({ ...current, address: event.target.value }))}
          data-testid="field-address"
        />
      </div>
      {showHousing && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="text-[11px] font-mono text-neutral-500">
            <div>Tipo de moradia</div>
            <select
              className="crud-input mt-1"
              aria-label="Tipo de moradia"
              value={editing.housing_type || ""}
              onChange={(event) => setEditing((current) => ({
                ...current,
                housing_type: event.target.value || null,
                ...(event.target.value === "APARTAMENTO" ? {} : { address_block: "", address_apartment: "" }),
              }))}
              data-testid="field-housing_type"
            >
              <option value="">Não informado</option>
              <option value="CASA">Casa</option>
              <option value="APARTAMENTO">Apartamento</option>
            </select>
          </div>
          {editing.housing_type === "APARTAMENTO" && (
            <>
              <div className="text-[11px] font-mono text-neutral-500">
                <div>Bloco</div>
                <input className="crud-input mt-1" aria-label="Bloco" placeholder="Ex.: B"
                  value={editing.address_block ?? ""}
                  onChange={(event) => setEditing((current) => ({ ...current, address_block: event.target.value }))}
                  data-testid="field-address_block" />
              </div>
              <div className="text-[11px] font-mono text-neutral-500">
                <div>Apartamento</div>
                <input className="crud-input mt-1" aria-label="Apartamento" placeholder="Ex.: 302"
                  value={editing.address_apartment ?? ""}
                  onChange={(event) => setEditing((current) => ({ ...current, address_apartment: event.target.value }))}
                  data-testid="field-address_apartment" />
              </div>
            </>
          )}
        </div>
      )}
      <p className="text-[11px] text-neutral-500">
        O endereço é buscado automaticamente ao completar o CEP. A distância sai do
        depósito (endereço da Empresa nas Configurações) pela rota de carro, ida e volta.
        {calculating ? " Calculando..." : " Rota: OSRM / OpenStreetMap."}
      </p>
      {locatedAddress && (
        <p className="text-[11px] text-neutral-600" data-testid="located-address">
          Endereço localizado: {locatedAddress}
          {routeKm?.location_precision && routeKm.location_precision !== "exact" && (
            <> · Precisão: {routeKm.location_precision_label || "aproximada"} — confira o ponto localizado</>
          )}
          {routeKm && (
            <> · Ida {Number(routeKm.one_way_km).toLocaleString("pt-BR")} km
            · Volta {Number(routeKm.return_km).toLocaleString("pt-BR")} km
            · Total {Number(routeKm.round_trip_km).toLocaleString("pt-BR")} km</>
          )}
        </p>
      )}
    </div>
  );
}
