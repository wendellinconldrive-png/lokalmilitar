import os
import sys
from datetime import date

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import push_notifications as push


def test_preferences_default_on_and_normalize_unknown():
    assert all(push.default_preferences().values())
    normalized = push.normalize_preferences(
        {"order_delivered": False, "desconhecido": False, "stock_entry": "sim"}
    )
    assert normalized["order_delivered"] is False
    assert normalized["stock_entry"] is True
    assert "desconhecido" not in normalized
    assert push.preference_allows(normalized, "order_delivered") is False
    assert push.preference_allows(None, "trip_scheduled") is True


def test_fulfilled_order_notifications_distinguish_delivered_and_picked_up():
    delivered = push.order_fulfilled_notification(
        {"id": "o1", "number": 10, "status": "Entregue",
         "customer_name": "Ana", "fulfilled_at": "2026-12-17T10:00:00-03:00"}
    )
    picked = push.order_fulfilled_notification(
        {"id": "o2", "number": 11, "status": "Retirado", "customer_name": "Beto"}
    )
    assert delivered["type"] == "order_delivered"
    assert "entregue" in delivered["title"]
    assert picked["type"] == "order_picked_up"
    assert "retirado" in picked["title"]
    assert push.order_fulfilled_notification({"id": "o3", "status": "Separado"}) is None


def test_stock_entry_notification_only_for_manual_entry():
    entry = push.stock_entry_notification(
        {"id": "m1", "kind": "ENTRADA", "product_name": "Farda", "size": "G", "qty": 12}
    )
    assert entry["type"] == "stock_entry"
    assert "+12" in entry["body"] and "tam. G" in entry["body"]
    assert push.stock_entry_notification(
        {"id": "m2", "kind": "SAIDA", "product_name": "Farda", "qty": 1}
    ) is None
    assert push.stock_entry_notification(
        {"id": "m3", "kind": "ENTRADA", "order_id": "o1", "qty": 1}
    ) is None


def test_scheduled_notifications_cover_orders_trips_and_pending_summary():
    today = date(2026, 12, 17)
    notifications = push.build_scheduled_notifications(
        [
            {"id": "o1", "number": 1, "status": "Separado",
             "expected_date": "2026-12-17", "customer_name": "Ana",
             "created_at": "2026-12-16T10:00:00-03:00"},
            {"id": "o2", "number": 2, "status": "Anotado",
             "expected_date": "2026-12-18", "customer_name": "Beto",
             "created_at": "2026-12-15T10:00:00-03:00"},
            {"id": "o3", "number": 3, "status": "Entregue",
             "expected_date": "2026-12-17",
             "created_at": "2026-12-10T10:00:00-03:00"},
            {"id": "o4", "number": 4, "status": "Anotado",
             "created_at": "2026-12-17T08:00:00-03:00"},
        ],
        [
            {"id": "t1", "type": "VIAGEM", "date": "2026-12-18",
             "description": "Entrega no quartel"},
            {"id": "t2", "type": "VIAGEM", "date": "2026-12-25",
             "description": "Longe"},
            {"id": "t3", "type": "INSUMO", "date": "2026-12-17"},
        ],
        today,
    )
    by_type = {}
    for item in notifications:
        by_type.setdefault(item["type"], []).append(item)
    assert len(by_type["order_scheduled"]) == 2
    assert len(by_type["trip_scheduled"]) == 1
    # Um resumo só, contando os pendentes de dias anteriores (o1 e o2),
    # sem o entregue nem o criado hoje.
    assert len(by_type["order_pending"]) == 1
    assert by_type["order_pending"][0]["id"] == "order_pending_summary:2026-12-17"
    assert "2 pedido(s)" in by_type["order_pending"][0]["title"]
