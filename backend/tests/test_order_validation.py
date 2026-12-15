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
