import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import catalog_extras as extras


def test_measurements_normalize_and_drop_blank_rows():
    assert extras.normalize_measurements([
        {"name": " Cintura ", "value": "82", "unit": "cm"},
        {"name": "Quadril", "value": "98-102"},
        {"name": "", "value": "", "unit": "cm"},
    ]) == [
        {"name": "Cintura", "value": "82", "unit": "cm"},
        {"name": "Quadril", "value": "98-102", "unit": "cm"},
    ]
    assert extras.normalize_measurements(None) == []
    assert extras.normalize_measurements([]) == []


@pytest.mark.parametrize("value", [
    [{"name": "Cintura", "value": ""}],
    [{"name": "", "value": "82"}],
    [{"name": "Cintura", "value": "82"}, {"name": "cintura", "value": "84"}],
    "cintura 82",
])
def test_measurements_reject_incomplete_or_duplicate(value):
    with pytest.raises(ValueError):
        extras.normalize_measurements(value)


def test_customer_prices_normalize_round_and_drop_unselected():
    assert extras.normalize_customer_product_prices([
        {"product_id": "p1", "price": 149.999},
        {"product_id": "", "price": 0},
        {"product_id": "p2", "price": 0},
    ], {"p1", "p2"}) == [
        {"product_id": "p1", "price": 150.0},
        {"product_id": "p2", "price": 0.0},
    ]
    assert extras.normalize_customer_product_prices(None) == []


@pytest.mark.parametrize("value,ids", [
    ([{"product_id": "p1", "price": -1}], {"p1"}),
    ([{"product_id": "p1", "price": "abc"}], {"p1"}),
    ([{"product_id": "p1", "price": float("inf")}], {"p1"}),
    ([{"product_id": "p1", "price": 10}, {"product_id": "p1", "price": 12}], {"p1"}),
    ([{"product_id": "sumiu", "price": 10}], {"p1"}),
])
def test_customer_prices_reject_invalid(value, ids):
    with pytest.raises(ValueError):
        extras.normalize_customer_product_prices(value, ids)
