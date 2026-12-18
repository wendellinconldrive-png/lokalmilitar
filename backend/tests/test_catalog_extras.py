import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import catalog_extras as extras


GRADE = [{"size": "P"}, {"size": "M"}, {"size": "G"}]


def test_measurements_normalize_per_size_and_drop_blank_rows():
    assert extras.normalize_measurements([
        {"size": "P", "name": " Cintura ", "value": "80", "unit": "cm"},
        {"size": "M", "name": "Cintura", "value": "84-88"},
        {"size": "G", "name": "", "value": "", "unit": "cm"},
    ], GRADE) == [
        {"size": "P", "name": "Cintura", "value": "80", "unit": "cm"},
        {"size": "M", "name": "Cintura", "value": "84-88", "unit": "cm"},
    ]
    assert extras.normalize_measurements(None, GRADE) == []
    assert extras.normalize_measurements([], GRADE) == []


def test_legacy_measurements_without_size_become_base_for_every_size():
    assert extras.normalize_measurements([
        {"name": "Cintura", "value": "82", "unit": "cm"},
        {"size": "M", "name": "Cintura", "value": "86", "unit": "cm"},
    ], GRADE) == [
        {"size": "P", "name": "Cintura", "value": "82", "unit": "cm"},
        {"size": "M", "name": "Cintura", "value": "86", "unit": "cm"},
        {"size": "G", "name": "Cintura", "value": "82", "unit": "cm"},
    ]
    # Sem grade, a medida antiga fica como está (nada se perde).
    assert extras.normalize_measurements(
        [{"name": "Cintura", "value": "82"}], []
    ) == [{"size": "", "name": "Cintura", "value": "82", "unit": "cm"}]


@pytest.mark.parametrize("value", [
    [{"size": "P", "name": "Cintura", "value": ""}],
    [{"size": "P", "name": "", "value": "80"}],
    # Duplicada no mesmo tamanho (em tamanhos diferentes pode).
    [{"size": "P", "name": "Cintura", "value": "80"},
     {"size": "P", "name": "cintura", "value": "81"}],
    # Tamanho fora da grade do produto.
    [{"size": "XG", "name": "Cintura", "value": "92"}],
    "cintura 82",
])
def test_measurements_reject_incomplete_duplicate_or_unknown_size(value):
    with pytest.raises(ValueError):
        extras.normalize_measurements(value, GRADE)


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
