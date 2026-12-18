"""Tipos, preferências e textos das notificações push do Lokal Militar.

Módulo puro (sem banco/rede) para poder ser testado isoladamente. O envio
em si fica em ``server.py``; aqui só decidimos *o que* avisar e *para quem*
a preferência permite.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo

LOCAL_TZ = ZoneInfo("America/Sao_Paulo")

# Ordem de exibição em Configurações > Avisos.
NOTIFICATION_TYPES = {
    "order_delivered": {
        "label": "Pedido entregue",
        "description": "Quando um pedido é marcado como entregue.",
    },
    "order_picked_up": {
        "label": "Pedido retirado",
        "description": "Quando um pedido é marcado como retirado pelo cliente.",
    },
    "order_pending": {
        "label": "Pedidos pendentes",
        "description": "Resumo diário, a partir das 9h, dos pedidos ainda em aberto.",
    },
    "order_scheduled": {
        "label": "Entregas agendadas",
        "description": "Pedido com data prevista para hoje ou amanhã.",
    },
    "trip_scheduled": {
        "label": "Viagens programadas",
        "description": "Viagem programada para hoje ou amanhã.",
    },
    "stock_entry": {
        "label": "Entrada de estoque",
        "description": "Quando uma entrada de estoque é lançada.",
    },
    "dashboard_event": {
        "label": "Quadro de avisos",
        "description": "Evento do quadro de avisos hoje ou amanhã.",
    },
    "maintenance": {
        "label": "Revisão de veículo",
        "description": "Revisão programada para hoje ou amanhã.",
    },
    "custom_notice": {
        "label": "Avisos personalizados",
        "description": "Avisos que você mesmo agendou em Configurações > Avisos, no horário definido.",
    },
}


def default_preferences():
    return {event_type: True for event_type in NOTIFICATION_TYPES}


def normalize_preferences(value):
    """Mescla o salvo com os padrões, descartando chave/tipo desconhecido."""
    preferences = default_preferences()
    if isinstance(value, dict):
        for event_type in preferences:
            if isinstance(value.get(event_type), bool):
                preferences[event_type] = value[event_type]
    return preferences


def preference_allows(preferences, event_type):
    return normalize_preferences(preferences).get(event_type, True)


def _local_date(value):
    if not value:
        return None
    if isinstance(value, datetime):
        return value.astimezone(LOCAL_TZ).date() if value.tzinfo else value.date()
    if isinstance(value, date):
        return value
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        try:
            return date.fromisoformat(str(value)[:10])
        except ValueError:
            return None
    return parsed.astimezone(LOCAL_TZ).date() if parsed.tzinfo else parsed.date()


def _when_label(days_before):
    return "hoje" if days_before == 0 else "amanhã"


def order_fulfilled_notification(order):
    """Aviso imediato de pedido entregue/retirado (ou None)."""
    status = order.get("status")
    if status not in ("Entregue", "Retirado"):
        return None
    picked_up = status == "Retirado"
    customer = order.get("customer_name") or "cliente"
    return {
        "id": f"order_fulfilled:{order.get('id')}:{status}:{order.get('fulfilled_at') or ''}",
        "type": "order_picked_up" if picked_up else "order_delivered",
        "title": f"Pedido #{order.get('number', '')} {'retirado' if picked_up else 'entregue'}",
        "body": f"{customer} · {status}",
        "url": "/pedidos",
    }


def stock_entry_notification(movement):
    """Aviso imediato de entrada de estoque (ou None)."""
    if movement.get("kind") != "ENTRADA" or movement.get("order_id"):
        return None
    qty = movement.get("qty") or 0
    qty_label = int(qty) if float(qty).is_integer() else qty
    size = movement.get("size")
    return {
        "id": f"stock_entry:{movement.get('id')}",
        "type": "stock_entry",
        "title": "Entrada de estoque",
        "body": (
            f"{movement.get('product_name') or 'Produto'}"
            f"{f' · tam. {size}' if size else ''} · +{qty_label} peça(s)"
        ),
        "url": "/estoque",
    }


def build_scheduled_notifications(orders, trips, today=None):
    """Avisos do dia: agendados, viagens e resumo de pendentes.

    Um aviso por pedido agendado/viagem (hoje e amanhã, ids distintos) e
    UM resumo de pendentes por dia, para não virar spam de um push por
    pedido em aberto.
    """
    today = today or datetime.now(LOCAL_TZ).date()
    notifications = []

    for order in orders:
        if order.get("status") in ("Entregue", "Retirado", "Cancelado"):
            continue
        expected = _local_date(order.get("expected_date"))
        if not expected:
            continue
        days_before = (expected - today).days
        if days_before in (0, 1):
            notifications.append({
                "id": f"order_scheduled:{order.get('id')}:{expected}:{days_before}",
                "type": "order_scheduled",
                "title": (
                    f"Entrega agendada {_when_label(days_before)}: "
                    f"pedido #{order.get('number', '')}"
                ),
                "body": (
                    f"{order.get('customer_name') or 'Cliente'} · "
                    f"status {order.get('status') or 'Anotado'}"
                ),
                "url": "/pedidos",
            })

    for trip in trips:
        if trip.get("type") != "VIAGEM":
            continue
        trip_date = _local_date(trip.get("date"))
        if not trip_date:
            continue
        days_before = (trip_date - today).days
        if days_before in (0, 1):
            notifications.append({
                "id": f"trip_scheduled:{trip.get('id')}:{trip_date}:{days_before}",
                "type": "trip_scheduled",
                "title": f"Viagem programada {_when_label(days_before)}",
                "body": trip.get("description") or trip.get("route") or "Confira a viagem programada.",
                "url": "/viagens",
            })

    pending = []
    for order in orders:
        if order.get("status") in ("Entregue", "Retirado", "Cancelado"):
            continue
        created = _local_date(order.get("created_at"))
        if created and today > created:
            pending.append(order)
    if pending:
        numbers = ", ".join(f"#{order.get('number', '')}" for order in pending[:5])
        extra = f" e mais {len(pending) - 5}" if len(pending) > 5 else ""
        notifications.append({
            "id": f"order_pending_summary:{today}",
            "type": "order_pending",
            "title": (
                f"{len(pending)} pedido(s) ainda pendente(s)"
                if len(pending) > 1
                else "1 pedido ainda pendente"
            ),
            "body": f"Pedidos {numbers}{extra} aguardando conclusão.",
            "url": "/pedidos",
        })
    return notifications
