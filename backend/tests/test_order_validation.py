import os
import sys
from pathlib import Path

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
os.environ.setdefault("DB_NAME", "lokalmilitar_test")
os.environ.setdefault("JWT_SECRET", "test-only-secret")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server import HTTPException, _validate_order_payload  # noqa: E402

ITEM = {"product_id": "p1", "name": "Farda", "size": "M", "qty": 2, "unit_price": 100}


def valid_payload(**overrides):
    payload = {"customer_name": "Cliente", "type": "VENDA", "status": "Anotado",
               "payment": "PIX", "items": [dict(ITEM)], "discount": 10}
    payload.update(overrides)
    return payload


def assert_rejected(payload, old=None):
    order = {**(old or {}), **payload}
    with pytest.raises(HTTPException) as excinfo:
        _validate_order_payload(order, payload, old=old)
    assert excinfo.value.status_code == 422
    return excinfo.value.detail


def test_valid_sale_passes():
    payload = valid_payload()
    assert _validate_order_payload(payload, payload) == 200


@pytest.mark.parametrize("overrides", [
    {"customer_name": "", "customer_id": None},
    {"items": []},
    {"type": "FOO"},
    {"status": "Orçamento"},
    {"payment": "Cheque"},
    {"discount": 250},
    {"items": [{**ITEM, "unit_price": 0}]},
    {"items": [{**ITEM, "qty": 1.5}]},
    {"items": [{**ITEM, "qty": 0}]},
])
def test_create_rejects_invalid(overrides):
    assert_rejected(valid_payload(**overrides))


def test_quote_without_items_is_allowed():
    payload = valid_payload(type="ORCAMENTO", items=[], discount=0)
    _validate_order_payload(payload, payload)


def test_exchange_zero_price_is_allowed():
    payload = valid_payload(type="TROCA", items=[{**ITEM, "unit_price": 0}], discount=0)
    _validate_order_payload(payload, payload)


def test_update_tolerates_legacy_values_when_untouched():
    old = {"customer_name": "Cliente", "type": "VENDA", "status": "Orçamento",
           "payment": "PIX", "items": [dict(ITEM)], "discount": 0}
    payload = {"notes": "ok"}
    _validate_order_payload({**old, **payload}, payload, old=old)


def test_update_rejects_invalid_touched_fields():
    old = valid_payload()
    assert_rejected({"discount": 999}, old=old)
    assert_rejected({"items": [{**ITEM, "qty": 2.5}]}, old=old)
    assert_rejected({"status": "Foo"}, old=old)
    assert_rejected({"items": []}, old=old)


# --- Entrega / prazo ---------------------------------------------------------

def test_delivery_and_due_date_valid_pass():
    payload = valid_payload(payment="Prazo", delivery_type="CORREIO",
                            expected_date="2026-12-20", payment_due_date="2027-01-10")
    _validate_order_payload(payload, payload)


@pytest.mark.parametrize("delivery_type", ["ENTREGA", "RETIRADA", "CORREIO", "A_PE", "UBER"])
def test_all_delivery_types_valid(delivery_type):
    payload = valid_payload(delivery_type=delivery_type)
    _validate_order_payload(payload, payload)


@pytest.mark.parametrize("overrides", [
    {"delivery_type": "MOTOBOY"},
    {"expected_date": "20/12/2026"},
    {"expected_date": "2026-13-01"},
    {"payment": "Prazo", "payment_due_date": "amanha"},
])
def test_create_rejects_invalid_delivery_or_dates(overrides):
    assert_rejected(valid_payload(**overrides))


def test_update_tolerates_legacy_delivery_values_when_untouched():
    old = valid_payload(delivery_type="ENTREGA", expected_date="2026-12-20T00:00:00")
    payload = {"notes": "ok"}
    _validate_order_payload({**old, **payload}, payload, old=old)
    assert_rejected({"delivery_type": "FOO"}, old=old)


# --- Idempotência ------------------------------------------------------------

def test_normalize_idempotency_key():
    from server import _normalize_idempotency_key
    assert _normalize_idempotency_key(None) is None
    assert _normalize_idempotency_key("  ") is None
    assert _normalize_idempotency_key(" 550e8400-e29b-41d4-a716-446655440000 ") == \
        "550e8400-e29b-41d4-a716-446655440000"
    for bad in ("curta", "com espaço no meio ok", "x" * 200):
        with pytest.raises(HTTPException) as excinfo:
            _normalize_idempotency_key(bad)
        assert excinfo.value.status_code == 422


def test_create_order_retry_returns_existing_without_side_effects(monkeypatch):
    import asyncio
    import server

    existing = {"id": "o1", "number": 42, "customer_name": "Cliente"}
    calls = {"find": 0}

    class FakeOrders:
        async def find_one(self, query, projection=None):
            calls["find"] += 1
            assert query == {"created_by": "u1", "idempotency_key": "retry-key-123"}
            return dict(existing)

    class FakeDb:
        orders = FakeOrders()

    monkeypatch.setattr(server, "db", FakeDb())
    result = asyncio.run(server.create_order(
        valid_payload(),
        user={"id": "u1", "role": "admin", "name": "Admin"},
        idempotency_key="retry-key-123",
    ))
    assert result == existing
    assert calls["find"] == 1


def test_uber_details_normalized():
    payload = valid_payload(delivery_type="UBER", uber_plate=" abc1d23 ",
                            uber_car_model=" Onix branco ", uber_pickup_at="2026-12-18T13:35")
    _validate_order_payload(payload, payload)
    assert payload["uber_plate"] == "ABC1D23"
    assert payload["uber_car_model"] == "Onix branco"


def test_uber_pickup_invalid_rejected():
    assert_rejected(valid_payload(delivery_type="UBER", uber_pickup_at="ontem"))


def test_invoice_number_normalized_on_create():
    payload = valid_payload(invoice_number="  123456  ")
    _validate_order_payload(payload, payload)
    assert payload["invoice_number"] == "123456"


def test_invoice_number_blank_becomes_none():
    payload = valid_payload(invoice_number="   ")
    _validate_order_payload(payload, payload)
    assert payload["invoice_number"] is None


def test_invoice_number_cleared_on_edit():
    old = valid_payload(invoice_number="123456")
    payload = {"invoice_number": ""}
    _validate_order_payload({**old, **payload}, payload, old=old)
    assert payload["invoice_number"] is None


def test_invoice_number_invalid_rejected():
    assert_rejected(valid_payload(invoice_number=123456))
    assert_rejected(valid_payload(invoice_number="1" * 45))


def test_invoice_number_untouched_on_status_only_update():
    old = valid_payload(invoice_number="123456")
    payload = {"status": "Separado"}
    _validate_order_payload({**old, **payload}, payload, old=old)
    assert "invoice_number" not in payload


def test_fulfill_invoice_update_sets_only_when_filled():
    from server import _fulfill_invoice_update

    assert _fulfill_invoice_update({"invoice_number": " 987 "}) == {"invoice_number": "987"}
    # Vazio/ausente no apaga a nota já salva no pedido.
    assert _fulfill_invoice_update({"invoice_number": ""}) == {}
    assert _fulfill_invoice_update({"invoice_number": None}) == {}
    assert _fulfill_invoice_update({}) == {}
    with pytest.raises(HTTPException):
        _fulfill_invoice_update({"invoice_number": "1" * 45})
