import asyncio
import os
import sys
from pathlib import Path

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
os.environ.setdefault("DB_NAME", "lokalmilitar_test")
os.environ.setdefault("JWT_SECRET", "test-only-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server import (  # noqa: E402
    HTTPException,
    _build_destination_geocoding_address,
    _build_depot_geocoding_address,
    _destination_geocode_attempts,
    _geocode_for_distance,
    _nearest_neighbor_order,
    _order_from_trip_waypoints,
    _prepare_trip,
    calculate_customer_distance,
    CustomerDistanceInput,
    mark_order_whatsapp_shared,
)

def test_depot_geocoding_query_includes_valid_cep():
    assert _build_depot_geocoding_address() == (
        "RUA SALUSTIANO SILVA 550, LOJA H, CEP 21745590, Rio de Janeiro, RJ, Brasil"
    )


def test_destination_geocoding_query_does_not_duplicate_formatted_cep():
    query = _build_destination_geocoding_address(
        "Rua Exemplo, 123, Centro, Rio de Janeiro - RJ, CEP 21745-590",
        "21745590",
    )

    assert query == "Rua Exemplo, 123, Centro, Rio de Janeiro - RJ, CEP 21745-590, Brasil"


def test_destination_geocoding_query_adds_missing_cep():
    query = _build_destination_geocoding_address("Rua Exemplo, 123", "21745590")

    assert query == "Rua Exemplo, 123, CEP 21745-590, Brasil"


def test_distance_geocoding_error_identifies_the_address(monkeypatch):
    def missing_address(_address):
        raise HTTPException(404, "Não foi possível localizar este endereço")

    monkeypatch.setattr("server._geocode_address", missing_address)

    with pytest.raises(HTTPException, match="endereço informado") as error:
        asyncio.run(_geocode_for_distance("Rua inexistente", "o endereço informado"))

    assert error.value.status_code == 404
    assert "Confira o endereço e o CEP" in error.value.detail


def test_gnv_trip_calculates_fuel_in_cubic_meters(monkeypatch):
    class Collection:
        def __init__(self, document):
            self.document = document

        async def find_one(self, *_args, **_kwargs):
            return self.document

    class Database:
        vehicles = Collection({
            "id": "vehicle-1",
            "name": "Veículo GNV",
            "fuel_types": ["GNV", "Gasolina"],
            "avg_consumption": 25,
        })
        settings = Collection({"fuel_prices": {"GNV": 2, "Gasolina": 6}})

    monkeypatch.setattr("server.db", Database())
    trip = asyncio.run(_prepare_trip({
        "vehicle_id": "vehicle-1",
        "fuel_type": "GNV",
        "km": 100,
        "fuel_price_per_unit": 2,
        "fuelings": [
            {"amount": 10, "price_per_unit": 2, "fuel_type": "GNV"},
            {"amount": 24, "price_per_unit": 6, "fuel_type": "Gasolina"},
        ],
    }))

    assert trip["fuel_quantity_unit"] == "m³"
    assert trip["fuel_quantity"] == 5
    assert trip["fuel_quantities"] == {
        "GNV": {"quantity": 5, "unit": "m³", "amount": 10},
        "Gasolina": {"quantity": 4, "unit": "L", "amount": 24},
    }
    assert trip["estimated_fuel_quantity"] == 4
    assert trip["fuel_consumption_by_type"] == {
        "GNV": {"quantity": 4, "unit": "m³", "distance_km": 100},
    }
    assert trip["fuel_liters"] == 0
    assert trip["fuelings"][0]["quantity"] == 5
    assert trip["fuelings"][0]["liters"] == 0
    assert trip["fuelings"][1]["quantity"] == 4
    assert trip["fuelings"][1]["unit"] == "L"
    assert trip["fuel_cost"] == 34


def test_trip_uses_secondary_fuel_for_remaining_distance(monkeypatch):
    class Collection:
        def __init__(self, document):
            self.document = document

        async def find_one(self, *_args, **_kwargs):
            return self.document

    class Database:
        vehicles = Collection({
            "id": "vehicle-1",
            "name": "Veículo GNV",
            "fuel_types": ["GNV", "Gasolina"],
            "avg_consumption": 10,
        })
        settings = Collection({"fuel_prices": {"GNV": 2, "Gasolina": 6}})

    monkeypatch.setattr("server.db", Database())
    trip = asyncio.run(_prepare_trip({
        "vehicle_id": "vehicle-1",
        "fuel_type": "GNV",
        "km": 100,
        "fuel_price_per_unit": 2,
        "fuelings": [
            {"amount": 14, "price_per_unit": 2, "fuel_type": "GNV"},
            {"amount": 18, "price_per_unit": 6, "fuel_type": "Gasolina"},
        ],
    }))

    assert trip["estimated_fuel_quantity"] == 10
    assert trip["fuel_quantities"] == {
        "GNV": {"quantity": 7, "unit": "m³", "amount": 14},
        "Gasolina": {"quantity": 3, "unit": "L", "amount": 18},
    }
    assert trip["fuel_consumption_by_type"] == {
        "GNV": {"quantity": 7, "unit": "m³", "distance_km": 70},
        "Gasolina": {"quantity": 3, "unit": "L", "distance_km": 30},
    }
    assert trip["fuel_cost"] == 32


def test_order_whatsapp_share_records_time_and_count(monkeypatch):
    class Orders:
        def __init__(self):
            self.order = {"id": "order-1", "whatsapp_share_count": 1}

        async def update_one(self, query, update):
            assert query == {"id": "order-1"}
            self.order["whatsapp_shared_at"] = update["$set"]["whatsapp_shared_at"]
            self.order["whatsapp_share_count"] += update["$inc"]["whatsapp_share_count"]
            return type("UpdateResult", (), {"matched_count": 1})()

        async def find_one(self, query, projection):
            assert query == {"id": "order-1"}
            assert projection == {"_id": 0}
            return self.order

    class Database:
        orders = Orders()

    monkeypatch.setattr("server.db", Database())
    order = asyncio.run(mark_order_whatsapp_shared("order-1", user={"id": "user-1"}))

    assert order["whatsapp_shared_at"]
    assert order["whatsapp_share_count"] == 2


def test_destination_attempts_start_structured_and_fall_back_to_cep():
    attempts = _destination_geocode_attempts(
        "Rua Exemplo, 123, Centro, Rio de Janeiro - RJ, CEP 21745-590",
        "21745590",
        {"logradouro": "Rua Exemplo", "bairro": "Centro",
         "localidade": "Rio de Janeiro", "uf": "RJ", "address_number": "123"},
    )
    assert attempts[0][0] == {
        "street": "123 Rua Exemplo", "city": "Rio de Janeiro",
        "postalcode": "21745-590", "country": "Brasil", "state": "RJ",
    }
    assert attempts[0][1] == "exact"
    precisions = [precision for _query, precision, _label in attempts]
    assert "street" in precisions and "cep" in precisions
    assert precisions[-1] == "city"


def test_distance_returns_real_round_trip(monkeypatch):
    async def depot_address():
        return "Rua do Depósito, 1"

    monkeypatch.setattr("server._depot_address", depot_address)
    monkeypatch.setattr("server._geocode_depot", lambda _a: (-22.9, -43.4, "Depósito"))
    monkeypatch.setattr(
        "server._geocode_destination",
        lambda *_a: (-22.8, -43.3, "Rua Exemplo, 123, Rio de Janeiro"),
    )
    # Ida 10,00 km e volta 11,50 km (mão única): total não é o dobro da ida.
    monkeypatch.setattr("server._osrm_route_legs_km", lambda _c: [10.0, 11.5])

    result = asyncio.run(calculate_customer_distance(
        CustomerDistanceInput(address="Rua Exemplo, 123", cep="21745590"),
        user={"id": "u1"},
    ))
    assert result == {
        "distance_km": 10.0,
        "one_way_km": 10.0,
        "return_km": 11.5,
        "round_trip_km": 21.5,
        "located_address": "Rua Exemplo, 123, Rio de Janeiro",
        "location_precision": "exact",
        "location_precision_label": "endereço completo",
    }


def test_trip_multi_destination_uses_circuit_not_double_each(monkeypatch):
    class Collection:
        def __init__(self, docs):
            self.docs = docs

        async def find_one(self, query, _projection=None):
            return self.docs.get(query["id"])

    class Database:
        customers = Collection({
            "c1": {"id": "c1", "name": "Cliente A", "address": "Rua A, 1",
                   "cep": "20000000", "distance_km": 10, "round_trip_km": 21},
            "c2": {"id": "c2", "name": "Cliente B", "address": "Rua B, 2",
                   "cep": "20000001", "distance_km": 8, "round_trip_km": 17},
        })
        suppliers = Collection({})
        vehicles = Collection({})
        settings = Collection({})

    async def circuit(_destinations):
        return 25.4

    monkeypatch.setattr("server.db", Database())
    monkeypatch.setattr("server._trip_circuit_km", circuit)
    trip = asyncio.run(_prepare_trip({
        "destinations": [
            {"destination_type": "cliente", "destination_id": "c1"},
            {"destination_type": "cliente", "destination_id": "c2"},
        ],
    }))
    # Circuito real (25,4), não 21 + 17 da soma ida-e-volta de cada um.
    assert trip["km"] == 25.4


def test_route_ordering_heuristics():
    # Depósito 0; paradas 1,2,3. Melhor circuito: 0→2→1→3→0.
    matrix = [
        [0, 5, 1, 9],
        [5, 0, 4, 2],
        [1, 4, 0, 8],
        [9, 2, 8, 0],
    ]
    assert _nearest_neighbor_order(matrix) == [2, 1, 3]
    waypoints = [
        {"waypoint_index": 0}, {"waypoint_index": 2},
        {"waypoint_index": 1}, {"waypoint_index": 3},
    ]
    assert _order_from_trip_waypoints(waypoints, 3) == [2, 1, 3]
    assert _order_from_trip_waypoints([{"waypoint_index": 0}], 3) is None


def test_trip_total_closes_with_two_fuels(monkeypatch):
    class Collection:
        def __init__(self, document=None):
            self.document = document

        async def find_one(self, *_args, **_kwargs):
            return self.document

    class Database:
        vehicles = Collection({"id": "v1", "name": "Carro", "fuel_types": ["Gasolina", "GNV"],
                               "avg_consumption": 10})
        settings = Collection({"fuel_prices": {"Gasolina": 6, "GNV": 2}})
        customers = Collection()
        suppliers = Collection()

    monkeypatch.setattr("server.db", Database())
    trip = asyncio.run(_prepare_trip({
        "vehicle_id": "v1", "fuel_type": "Gasolina", "km": 100,
        "amount": 20, "daily_allowance": 50,
        "fuelings": [
            {"fuel_type": "Gasolina", "amount": 14, "price_per_unit": 6},
            {"fuel_type": "GNV", "amount": 20, "price_per_unit": 2},
        ],
        "tolls": [{"description": "Praça A", "amount": 12.5}],
    }))
    assert trip["fuel_quantities"]["Gasolina"]["amount"] == 14
    assert trip["fuel_quantities"]["GNV"]["amount"] == 20
    assert trip["fuel_cost"] == 34
    # 34 combustíveis + 12,50 pedágios + 50 diária + 20 outros = 116,50
    assert trip["total_cost"] == 116.5
    assert trip["cost_per_km"] == 1.17


def test_trip_rejects_negative_amounts(monkeypatch):
    class Collection:
        async def find_one(self, *_args, **_kwargs):
            return None

    class Database:
        vehicles = Collection()
        settings = Collection()
        customers = Collection()
        suppliers = Collection()

    monkeypatch.setattr("server.db", Database())
    with pytest.raises(HTTPException, match="não negativo"):
        asyncio.run(_prepare_trip({"km": -5}))


def test_attempts_parse_saved_address_without_viacep_parts():
    # Cadastro existente editado: sem partes do ViaCEP, o texto salvo basta
    # para montar a consulta estruturada (regressão do erro ao digitar número).
    attempts = _destination_geocode_attempts(
        "Rua Exemplo, 150, Bairro Exemplo, Rio de Janeiro - RJ, CEP 20000-000",
        "20000000",
        {},
    )
    assert attempts[0][0]["street"] == "150 Rua Exemplo"
    assert attempts[0][0]["city"] == "Rio de Janeiro"
    assert attempts[0][1] == "exact"


def test_geocode_degrades_to_cep_point_instead_of_error(monkeypatch):
    # Regra: nunca deixar o km zerado — sem o número, usa o ponto do CEP/rua
    # avisando a precisão; erro só se nem o CEP localizar.
    from server import _geocode_destination
    import json as _json

    def fake_query(params_json):
        params = _json.loads(params_json)
        if "postalcode" in params and "street" not in params:
            return (-22.87, -43.41, "CEP localizado")
        return None

    monkeypatch.setattr("server._geocode_query", fake_query)
    result = _geocode_destination(
        "Rua Exemplo, 150, Bairro Exemplo, Rio de Janeiro - RJ, CEP 20000-000",
        "20000000",
        {},
    )
    assert result[2] == "CEP localizado"
    assert result[3] == "cep"


def test_depot_attempts_start_structured_without_complement():
    # Regressão: texto livre com "LOJA H" + CEP sem hífen volta vazio do
    # Nominatim e derrubava a distância de qualquer cadastro.
    from server import _depot_geocode_attempts

    attempts = _depot_geocode_attempts(
        "RUA EXEMPLO 550, LOJA H, CEP 20000000"
    )
    first = attempts[0][0]
    assert first["street"] == "RUA EXEMPLO 550"
    assert first["city"] == "Rio de Janeiro"
    assert first["postalcode"] == "20000-000"
    assert all("LOJA" not in str(query) for query, _p, _l in attempts[:3])


def test_depot_geocode_uses_structured_attempt(monkeypatch):
    from server import _geocode_depot
    import json as _json

    seen = []

    def fake_query(params_json):
        params = _json.loads(params_json)
        seen.append(params)
        if params.get("street"):
            return (-22.87, -43.41, "Depósito localizado")
        return None

    monkeypatch.setattr("server._geocode_query", fake_query)
    result = _geocode_depot("RUA EXEMPLO 550, LOJA H, CEP 20000000")
    assert result[2] == "Depósito localizado"
    assert seen[0].get("street")


def test_distance_depot_error_is_not_masked_as_customer_address(monkeypatch):
    async def depot_address():
        return "Rua do Depósito, 1"

    def missing_depot(_address):
        raise HTTPException(404, "Não foi possível localizar o endereço do depósito")

    monkeypatch.setattr("server._depot_address", depot_address)
    monkeypatch.setattr("server._geocode_depot", missing_depot)
    monkeypatch.setattr(
        "server._geocode_destination",
        lambda *_a: (-22.8, -43.3, "Rua Exemplo", "exact", "endereço completo"),
    )
    with pytest.raises(HTTPException, match="depósito") as error:
        asyncio.run(calculate_customer_distance(
            CustomerDistanceInput(address="Rua Exemplo, 123", cep="20000000"),
            user={"id": "u1"},
        ))
    assert "Configurações" in error.value.detail


def test_address_complement_display_only():
    from server import _address_complement
    assert _address_complement({"housing_type": "APARTAMENTO", "address_block": "B", "address_apartment": "302"}) == "Apartamento · Bloco B · Apto 302"
    assert _address_complement({"housing_type": "CASA"}) == "Casa"
    assert _address_complement({}) == ""
    assert _address_complement(None) == ""
