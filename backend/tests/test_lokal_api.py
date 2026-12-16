# LOKAL MILITAR ERP - backend regression tests (open access, users, products, stock, orders, desmontagem, trocas, commissions, crud, settings)
import os
import uuid
import io
import zipfile
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse
from gridfs import GridFS
from pymongo import MongoClient
import pytest
import requests

def _base():
    url = os.environ.get("REACT_APP_BACKEND_URL", "http://127.0.0.1:8765")
    if urlparse(url).hostname not in {"localhost", "127.0.0.1", "::1"} and os.environ.get("ALLOW_REMOTE_TEST_BACKEND") != "true":
        raise RuntimeError("Tests refuse remote backends by default; use a local test API or explicitly set ALLOW_REMOTE_TEST_BACKEND=true")
    return url.rstrip("/")

BASE_URL = _base()
CREATED = {"products": [], "orders": [], "users": [], "customers": [], "suppliers": [], "categories": [], "expenses": [], "vehicles": []}


@pytest.fixture(scope="session")
def admin():
    s = requests.Session()
    yield s
    order_ids = set(CREATED["orders"])
    if order_ids:
        orders = s.get(f"{BASE_URL}/api/orders").json()
        CREATED["customers"].extend(
            order.get("customer_id")
            for order in orders
            if order.get("id") in order_ids and order.get("customer_id")
        )
    for coll, ids in CREATED.items():
        for i in ids:
            path = "auth/users" if coll == "users" else coll
            s.delete(f"{BASE_URL}/api/{path}/{i}")


def _prod(admin, name, sizes, **kw):
    sku = "TEST_" + uuid.uuid4().hex[:6]
    r = admin.post(f"{BASE_URL}/api/products", json={"name": name, "sku": sku, "price": 100, "cost": 50,
                                                      "sizes": sizes, **kw})
    assert r.status_code == 200, r.text
    CREATED["products"].append(r.json()["id"])
    return r.json()


def _stock(admin, pid, size):
    p = admin.get(f"{BASE_URL}/api/products").json()
    p = next(x for x in p if x["id"] == pid)
    for s in p["sizes"]:
        if s["size"] == size:
            return s["stock"]
    return None


# --- Open access ---
class TestOpenAccess:
    def test_endpoints_work_without_credentials(self):
        assert requests.get(f"{BASE_URL}/api/products").status_code == 200
        response = requests.get(f"{BASE_URL}/api/auth/me")
        assert response.status_code == 200
        assert response.json()["id"] == "public-access"

    def test_login_rejects_invalid_credentials(self):
        response = requests.post(f"{BASE_URL}/api/auth/login", json={"email": "x@example.com", "password": "x"})
        assert response.status_code == 401


class TestBackupRestore:
    def test_restore_rejects_invalid_archive(self, admin):
        response = admin.post(
            f"{BASE_URL}/api/dashboard/backups/restore",
            files={"backup_file": ("invalid.zip", b"not a zip archive", "application/zip")},
        )
        assert response.status_code == 400

    def test_delete_backup_removes_gridfs_file_and_metadata(self, admin):
        backup_id = str(uuid.uuid4())
        closure_year = 2100 + int(uuid.uuid4().hex[:4], 16) % 7899
        closure_date = f"{closure_year}-01-01"
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            gridfs_id = GridFS(database).put(b"old backup", filename="old-backup.zip")
            database.backups.insert_one({
                "id": backup_id,
                "day": "2026-01-01",
                "created_at": "2026-01-01T00:00:00+00:00",
                "filename": "old-backup.zip",
                "gridfs_id": str(gridfs_id),
                "size_bytes": 10,
            })
            database.day_closures.insert_one({
                "date": closure_date,
                "backup_id": backup_id,
            })

        response = admin.delete(f"{BASE_URL}/api/dashboard/backups/{backup_id}")
        assert response.status_code == 200, response.text
        assert response.json() == {"deleted": True}
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            assert database.backups.find_one({"id": backup_id}) is None
            assert not GridFS(database).exists(gridfs_id)
            assert database.day_closures.find_one({"backup_id": backup_id}) is None
            database.day_closures.delete_one({"date": closure_date})


# --- Users / vendedor RBAC ---
class TestUsers:
    def test_vendor_flow(self, admin):
        email = f"test_vend_{uuid.uuid4().hex[:6]}@lokal.com"
        r = admin.post(f"{BASE_URL}/api/auth/users", json={"email": email, "password": "vend12345678", "name": "TEST_Vend", "role": "vendedor"})
        assert r.status_code == 200, r.text
        uid = r.json()["id"]
        CREATED["users"].append(uid)
        dup = admin.post(f"{BASE_URL}/api/auth/users", json={"email": email, "password": "x", "name": "x"})
        assert dup.status_code == 400
        c = requests.post(f"{BASE_URL}/api/auth/users", json={"email": "test_x@x.com", "password": "test12345678", "name": "x"})
        assert c.status_code == 200
        CREATED["users"].append(c.json()["id"])
        d = requests.delete(f"{BASE_URL}/api/auth/users/{uid}")
        assert d.status_code == 200
        # Orders use the shared public-access identity when running without credentials.
        o = requests.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_C", "items": [], "type": "ORCAMENTO", "status": "Anotado"})
        assert o.status_code == 200 and o.json()["vendor_id"] == "public-access"
        CREATED["orders"].append(o.json()["id"])


# --- Products ---
class TestProducts:
    def test_products_store_only_public_photo_urls(self, admin):
        legacy_photo = "data:image/png;base64,Zm9v"
        photo_url = "https://images.example.com/product.jpg"
        product = _prod(
            admin,
            "TEST_Produto com foto",
            [{"size": "M", "stock": 1}],
            photo=legacy_photo,
            photo_url=photo_url,
        )

        listing = admin.get(f"{BASE_URL}/api/products")
        assert listing.status_code == 200
        listed_product = next(item for item in listing.json() if item["id"] == product["id"])
        assert "photo" not in listed_product
        assert listed_product["photo_url"] == photo_url

        detail = admin.get(f"{BASE_URL}/api/products/{product['id']}")
        assert detail.status_code == 200
        assert "photo" not in detail.json()
        assert detail.json()["photo_url"] == photo_url

        legacy_image_route = admin.get(f"{BASE_URL}/api/products/{product['id']}/photo")
        assert legacy_image_route.status_code == 404

        with MongoClient(os.environ["MONGO_URL"]) as client:
            client[os.environ["DB_NAME"]].products.update_one(
                {"id": product["id"]},
                {"$set": {"photo": legacy_photo}},
            )
        updated = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"photo": legacy_photo, "price": 125},
        )
        assert updated.status_code == 200, updated.text
        assert "photo" not in updated.json()
        assert updated.json()["photo_url"] == photo_url

    def test_product_photo_url_must_be_http_or_https(self, admin):
        response = admin.post(
            f"{BASE_URL}/api/products",
            json={
                "name": "TEST_Produto com link inválido",
                "sku": "TEST_" + uuid.uuid4().hex[:6],
                "photo_url": "javascript:alert(1)",
            },
        )
        assert response.status_code == 400

    def test_crud_with_sizes_and_kit(self, admin):
        a = _prod(admin, "TEST_Boina", [{"size": "M", "stock": 3, "stock_min": 1}])
        kit = _prod(admin, "TEST_Kit Conjunto", [{"size": "M", "stock": 1}], is_kit=True,
                    kit_items=[{"product_id": a["id"], "size": "M", "qty": 1}])
        assert kit["is_kit"] and kit["kit_items"][0]["product_id"] == a["id"]
        u = admin.put(f"{BASE_URL}/api/products/{a['id']}", json={"price": 77})
        assert u.status_code == 200 and u.json()["price"] == 77
        # desmontar kit -> child +1
        r = admin.post(f"{BASE_URL}/api/products/{kit['id']}/desmontar_kit", json={"size": "M"})
        assert r.status_code == 200
        assert _stock(admin, a["id"], "M") == 4
        assert _stock(admin, kit["id"], "M") == 0

    def test_manual_montage_consumes_components_and_prevalidates_stock(self, admin):
        trouser = _prod(admin, "TEST_Calca montagem", [{"size": "M", "stock": 2}])
        jacket = _prod(admin, "TEST_Gandola montagem", [{"size": "M", "stock": 3}])
        uniform = _prod(
            admin,
            "TEST_Farda montagem",
            [{"size": "M", "stock": 0}],
            linked_ids=[trouser["id"], jacket["id"]],
        )

        response = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json={"size": "M", "qty": 2},
        )
        assert response.status_code == 200, response.text
        assert _stock(admin, uniform["id"], "M") == 2
        assert _stock(admin, trouser["id"], "M") == 0
        assert _stock(admin, jacket["id"], "M") == 1

        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        montage_movements = [
            movement for movement in movements
            if movement["product_id"] in {uniform["id"], trouser["id"], jacket["id"]}
            and movement["kind"] in {"MONTAGEM_SAIDA", "MONTAGEM_ENTRADA"}
        ]
        assert len(montage_movements) == 6
        assert sum(movement["kind"] == "MONTAGEM_SAIDA" for movement in montage_movements) == 4
        assert sum(movement["kind"] == "MONTAGEM_ENTRADA" for movement in montage_movements) == 2

        insufficient = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json={"size": "M", "qty": 2},
        )
        assert insufficient.status_code == 400
        assert _stock(admin, uniform["id"], "M") == 2
        assert _stock(admin, trouser["id"], "M") == 0
        assert _stock(admin, jacket["id"], "M") == 1


# --- Stock movements ---
class TestStock:
    def test_entrada_saida_avaria(self, admin):
        p = _prod(admin, "TEST_Coturno", [{"size": "40", "stock": 2}])
        r = admin.post(f"{BASE_URL}/api/stock_movements", json={"product_id": p["id"], "product_name": p["name"], "size": "40", "qty": 5, "kind": "ENTRADA", "nf": "TEST_NF1"})
        assert r.status_code == 200
        assert _stock(admin, p["id"], "40") == 7
        admin.post(f"{BASE_URL}/api/stock_movements", json={"product_id": p["id"], "product_name": p["name"], "size": "40", "qty": 2, "kind": "SAIDA"})
        admin.post(f"{BASE_URL}/api/stock_movements", json={"product_id": p["id"], "product_name": p["name"], "size": "40", "qty": 1, "kind": "AVARIA"})
        assert _stock(admin, p["id"], "40") == 4
        hist = admin.get(f"{BASE_URL}/api/stock_movements").json()
        assert len([h for h in hist if h["product_id"] == p["id"]]) >= 3

    def test_stock_reconciliation_sets_counted_quantities_and_logs_differences(self, admin):
        product = _prod(admin, "TEST_Conferencia", [
            {"size": "P", "stock": 2},
            {"size": "M", "stock": 5},
            {"size": "G", "stock": 1},
        ])

        response = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile",
            json={"items": [
                {"product_id": product["id"], "size": "P", "quantity": 4},
                {"product_id": product["id"], "size": "M", "quantity": 3},
                {"product_id": product["id"], "size": "G", "quantity": 1},
            ]},
        )

        assert response.status_code == 200, response.text
        assert response.json() == {"updated": 2}
        assert _stock(admin, product["id"], "P") == 4
        assert _stock(admin, product["id"], "M") == 3
        assert _stock(admin, product["id"], "G") == 1
        movements = [
            movement for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement["product_id"] == product["id"]
            and movement.get("reason") == "Ajuste por conferência de estoque"
        ]
        assert {(movement["size"], movement["kind"], movement["qty"], movement["reason"]) for movement in movements} == {
            ("P", "ENTRADA", 2, "Ajuste por conferência de estoque"),
            ("M", "SAIDA", 2, "Ajuste por conferência de estoque"),
        }
        movement_by_size = {movement["size"]: movement for movement in movements}
        assert movement_by_size["P"]["previous_quantity"] == 2
        assert movement_by_size["P"]["quantity_after"] == 4
        assert movement_by_size["M"]["previous_quantity"] == 5
        assert movement_by_size["M"]["quantity_after"] == 3

    def test_stock_reconciliation_rejects_duplicate_rows_without_changing_stock(self, admin):
        product = _prod(admin, "TEST_Conferencia duplicada", [{"size": "U", "stock": 3}])

        response = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile",
            json={"items": [
                {"product_id": product["id"], "size": "U", "quantity": 4},
                {"product_id": product["id"], "size": "U", "quantity": 5},
            ]},
        )

        assert response.status_code == 400
        assert _stock(admin, product["id"], "U") == 3


# --- Orders / commission / desmontagem / trocas ---
class TestOrders:
    def test_dashboard_pending_lists_products_that_can_be_assembled(self, admin):
        trousers = _prod(admin, "TEST_Calça montável", [
            {"size": "M", "stock": 5},
            {"size": "G", "stock": 1},
        ])
        jacket = _prod(admin, "TEST_Gandola montável", [
            {"size": "M", "stock": 2},
            {"size": "G", "stock": 4},
        ])
        uniform = _prod(
            admin,
            "TEST_Farda montável",
            [{"size": "M", "stock": 0}, {"size": "G", "stock": 0}],
            linked_ids=[trousers["id"], jacket["id"]],
        )

        response = admin.get(f"{BASE_URL}/api/dashboard/pending")
        assert response.status_code == 200, response.text
        assemblies = [item for item in response.json()["items"] if item["type"] == "montagem"]
        assert len(assemblies) == 1
        assembly = assemblies[0]
        assert assembly["id"] == "assembly:available"
        assert assembly["type"] == "montagem"
        assert assembly["title"] == "1 produto disponível para montagem"
        assert "tamanhos e as quantidades disponíveis" in assembly["body"]
        assert assembly["url"] == "/produtos?montaveis=1"
    def test_order_rejects_item_without_product(self, admin):
        response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Item_sem_produto",
                "items": [{
                    "product_id": "",
                    "name": "",
                    "size": "",
                    "qty": 1,
                    "unit_price": 0,
                }],
            },
        )
        assert response.status_code == 400
        assert "produto" in response.json()["detail"].lower()

    def test_order_creation_business_validation(self, admin):
        product = _prod(admin, "TEST_Validacao_Pedido", [{"size": "U", "stock": 10}])
        item = {"product_id": product["id"], "name": product["name"], "size": "U", "qty": 1, "unit_price": 100}
        cases = [
            ({"items": [item]}, "cliente"),
            ({"customer_name": "TEST_Validacao", "items": []}, "item"),
            ({"customer_name": "TEST_Validacao", "items": [item], "type": "FOO"}, "tipo"),
            ({"customer_name": "TEST_Validacao", "items": [item], "status": "Orçamento"}, "status"),
            ({"customer_name": "TEST_Validacao", "items": [item], "payment": "Cheque"}, "pagamento"),
            ({"customer_name": "TEST_Validacao", "items": [item], "discount": 150}, "desconto"),
            ({"customer_name": "TEST_Validacao", "items": [{**item, "unit_price": 0}]}, "preço"),
            ({"customer_name": "TEST_Validacao", "items": [{**item, "qty": 1.5}]}, "quantidade"),
            ({"customer_name": "TEST_Validacao", "items": [{**item, "qty": 0}]}, "quantidade"),
        ]
        for payload, expected in cases:
            response = admin.post(f"{BASE_URL}/api/orders", json=payload)
            assert response.status_code == 422, (payload, response.text)
            assert expected in response.json()["detail"].lower(), (payload, response.text)

        # ORCAMENTO sem itens continua permitido.
        quote = admin.post(
            f"{BASE_URL}/api/orders",
            json={"customer_name": "TEST_Validacao", "items": [], "type": "ORCAMENTO"},
        )
        assert quote.status_code == 200, quote.text
        CREATED["orders"].append(quote.json()["id"])

        # Update também valida desconto e quantidade fracionária.
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={"customer_name": "TEST_Validacao", "items": [item]},
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        bad_discount = admin.put(f"{BASE_URL}/api/orders/{order['id']}", json={"discount": 999})
        assert bad_discount.status_code == 422, bad_discount.text
        bad_qty = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"items": [{**item, "qty": 2.5}]},
        )
        assert bad_qty.status_code == 422, bad_qty.text
        # Update parcial de status continua funcionando.
        ok = admin.put(f"{BASE_URL}/api/orders/{order['id']}", json={"status": "Separado"})
        assert ok.status_code == 200, ok.text

    def test_novo_pedido_inicia_anotado_e_baixa_estoque_ao_separar(self, admin):
        product = _prod(admin, "TEST_Status_Separado", [{"size": "U", "stock": 4}])
        response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Status_Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert response.status_code == 200, response.text
        order = response.json()
        CREATED["orders"].append(order["id"])
        assert order["status"] == "Anotado"
        assert _stock(admin, product["id"], "U") == 4
        assert not [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        customer = next(
            item for item in admin.get(f"{BASE_URL}/api/customers").json()
            if item["id"] == order["customer_id"]
        )
        CREATED["customers"].append(customer["id"])
        assert customer["name"] == "TEST_Status_Separado"

        separated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert separated.status_code == 200, separated.text
        assert _stock(admin, product["id"], "U") == 2
        assert separated.json()["stock_applied"] is True

    def test_admin_can_mark_order_anotado_without_changing_stock_and_reseparate(self, admin):
        product = _prod(admin, "TEST_Anotado_Sem_Movimentar", [{"size": "U", "stock": 4}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Anotado_Sem_Movimentar",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])

        separated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert separated.status_code == 200, separated.text
        assert _stock(admin, product["id"], "U") == 2

        reconciled = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile",
            json={"items": [{"product_id": product["id"], "size": "U", "quantity": 4}]},
        )
        assert reconciled.status_code == 200, reconciled.text
        assert _stock(admin, product["id"], "U") == 4

        annotated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Anotado", "preserve_stock": True},
        )
        assert annotated.status_code == 200, annotated.text
        assert annotated.json()["status"] == "Anotado"
        assert annotated.json()["stock_applied"] is False
        assert _stock(admin, product["id"], "U") == 4
        order_movements = [
            movement for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        assert len(order_movements) == 1
        assert order_movements[0]["stock_sync_ignored"] is True

        reseparated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert reseparated.status_code == 200, reseparated.text
        # A baixa preservada continua valendo: separar de novo não baixa
        # segunda vez, mesmo com a conferência feita no meio do caminho.
        assert _stock(admin, product["id"], "U") == 4
        order_movements = [
            movement for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        assert len(order_movements) == 1
        assert order_movements[0].get("stock_sync_ignored") is not True
        assert not order_movements[0].get("reversed_at")

    def test_order_cannot_be_separated_or_fulfilled_without_stock_or_disassembly_source(self, admin):
        product = _prod(admin, "TEST_Estoque_Insuficiente", [{"size": "U", "stock": 1}])
        response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Estoque_Insuficiente",
                "items": [
                    {
                        "product_id": product["id"],
                        "name": product["name"],
                        "size": "U",
                        "qty": 1,
                        "unit_price": 10,
                    },
                    {
                        "product_id": product["id"],
                        "name": product["name"],
                        "size": "U",
                        "qty": 1,
                        "unit_price": 10,
                    },
                ],
            },
        )
        assert response.status_code == 200, response.text
        order = response.json()
        CREATED["orders"].append(order["id"])

        separated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert separated.status_code == 400
        assert "Estoque insuficiente" in separated.json()["detail"]
        assert _stock(admin, product["id"], "U") == 1

        fulfilled = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert fulfilled.status_code == 400
        assert "Estoque insuficiente" in fulfilled.json()["detail"]
        current_order = admin.get(f"{BASE_URL}/api/orders/{order['id']}").json()
        assert current_order["status"] == "Anotado"
        assert _stock(admin, product["id"], "U") == 1
        assert not [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]

    def test_concurrent_order_fulfillments_preserve_stock_and_movements(self, admin):
        product = _prod(admin, "TEST_Baixa_Concorrente", [{"size": "U", "stock": 20}])
        orders = []
        for index in range(10):
            response = admin.post(
                f"{BASE_URL}/api/orders",
                json={
                    "customer_name": f"TEST_Baixa_Concorrente_{index}",
                    "status": "Separado",
                    "items": [{
                        "product_id": product["id"],
                        "name": product["name"],
                        "size": "U",
                        "qty": 1,
                        "unit_price": 10,
                    }],
                },
            )
            assert response.status_code == 200, response.text
            order = response.json()
            orders.append(order)
            CREATED["orders"].append(order["id"])

        def fulfill(order):
            return requests.post(
                f"{BASE_URL}/api/orders/{order['id']}/fulfill",
                json={"delivery_type": "RETIRADA"},
                timeout=15,
            )

        with ThreadPoolExecutor(max_workers=len(orders)) as executor:
            responses = list(executor.map(fulfill, orders))

        assert all(response.status_code == 200 for response in responses), [
            response.text for response in responses if response.status_code != 200
        ]
        assert _stock(admin, product["id"], "U") == 10
        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        order_movements = [
            movement for movement in movements
            if movement.get("order_id") in {order["id"] for order in orders}
        ]
        assert len(order_movements) == 10
        assert sum(movement["qty"] for movement in order_movements if movement["kind"] == "SAIDA") == 10

    def test_concurrent_fulfillment_of_same_order_is_applied_once(self, admin):
        product = _prod(admin, "TEST_Baixa_Pedido_Duplicada", [{"size": "U", "stock": 5}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Baixa_Pedido_Duplicada",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])

        def fulfill():
            return requests.post(
                f"{BASE_URL}/api/orders/{order['id']}/fulfill",
                json={"delivery_type": "RETIRADA"},
                timeout=15,
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            responses = list(executor.map(lambda _: fulfill(), range(2)))

        assert sum(response.status_code == 200 for response in responses) == 1, [
            (response.status_code, response.text) for response in responses
        ]
        assert _stock(admin, product["id"], "U") == 3
        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        order_movements = [movement for movement in movements if movement.get("order_id") == order["id"]]
        assert len(order_movements) == 1
        assert order_movements[0]["kind"] == "SAIDA" and order_movements[0]["qty"] == 2

    def test_fulfillment_decrements_product_with_empty_size(self, admin):
        product = _prod(admin, "TEST_Baixa_Tamanho_Vazio", [{"size": "", "stock": 4}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Baixa_Tamanho_Vazio",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])

        completed = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert completed.status_code == 200, completed.text
        product_after = next(
            item for item in admin.get(f"{BASE_URL}/api/products").json()
            if item["id"] == product["id"]
        )
        assert product_after["sizes"] == [{"size": "", "stock": 2, "stock_min": 0}]
        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        order_movements = [movement for movement in movements if movement.get("order_id") == order["id"]]
        assert len(order_movements) == 1
        assert order_movements[0]["kind"] == "SAIDA" and order_movements[0]["qty"] == 2

    def test_completed_order_marked_applied_without_movements_is_repaired(self, admin):
        from pymongo import MongoClient

        product = _prod(admin, "TEST_Baixa_Pendente_Antiga", [{"size": "U", "stock": 5}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Baixa_Pendente_Antiga",
                "status": "Anotado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        with MongoClient(os.environ["MONGO_URL"]) as client:
            client[os.environ["DB_NAME"]].orders.update_one(
                {"id": order["id"]},
                {"$set": {"status": "Entregue", "stock_applied": True}},
            )

        retried = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Entregue"},
        )
        assert retried.status_code == 200, retried.text
        assert retried.json()["stock_applied"] is True
        assert _stock(admin, product["id"], "U") == 3
        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        order_movements = [movement for movement in movements if movement.get("order_id") == order["id"]]
        assert len(order_movements) == 1
        assert order_movements[0]["kind"] == "SAIDA" and order_movements[0]["qty"] == 2

    def test_completed_order_with_partial_movement_is_reconciled(self, admin):
        from pymongo import MongoClient

        product = _prod(admin, "TEST_Baixa_Parcial", [{"size": "U", "stock": 5}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Baixa_Parcial",
                "status": "Anotado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            sizes = database.products.find_one({"id": product["id"]})["sizes"]
            sizes[0]["stock"] = 4
            database.products.update_one({"id": product["id"]}, {"$set": {"sizes": sizes}})
            database.orders.update_one(
                {"id": order["id"]},
                {"$set": {"status": "Entregue", "stock_applied": True}},
            )
            database.stock_movements.insert_one({
                "id": uuid.uuid4().hex,
                "product_id": product["id"],
                "product_name": product["name"],
                "size": "U",
                "qty": 1,
                "kind": "SAIDA",
                "reason": f"VENDA pedido #{order['number']}",
                "order_id": order["id"],
                "created_at": "2025-01-01T00:00:00+00:00",
            })

        retried = admin.post(f"{BASE_URL}/api/orders/{order['id']}/repair-stock")
        assert retried.status_code == 200, retried.text
        assert retried.json()["stock_applied"] is True
        assert _stock(admin, product["id"], "U") == 3
        movements = admin.get(f"{BASE_URL}/api/stock_movements").json()
        order_movements = [movement for movement in movements if movement.get("order_id") == order["id"]]
        # A baixa parcial antiga não é apagada: ela é estornada e a baixa
        # completa entra como novo movimento vigente.
        assert sorted(movement["kind"] for movement in order_movements) == [
            "ESTORNO", "SAIDA", "SAIDA",
        ]
        active_movements = [
            movement for movement in order_movements
            if movement["kind"] == "SAIDA" and not movement.get("reversed_at")
        ]
        assert len(active_movements) == 1
        assert active_movements[0]["qty"] == 2

    def test_separated_status_tracks_when_order_was_separated(self, admin):
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={"customer_name": "TEST_Separado", "items": [], "status": "Aprovado"},
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        assert "separated_at" not in order

        separated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert separated.status_code == 200, separated.text
        assert separated.json()["separated_at"]

        reopened = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Aprovado"},
        )
        assert reopened.status_code == 200, reopened.text
        assert reopened.json().get("separated_at") is None

    def test_order_signatures_are_only_returned_by_detail_endpoint(self, admin):
        signature = "data:image/png;base64,Zm9v"
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Assinatura",
                "status": "Orçamento",
                "signature": signature,
                "items": [],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])

        listing = admin.get(f"{BASE_URL}/api/orders")
        assert listing.status_code == 200
        listed_order = next(item for item in listing.json() if item["id"] == order["id"])
        assert "signature" not in listed_order

        detail = admin.get(f"{BASE_URL}/api/orders/{order['id']}")
        assert detail.status_code == 200
        assert detail.json()["signature"] == signature

    def test_venda_aprovado_stock_and_commission(self, admin):
        p = _prod(admin, "TEST_Cinto", [{"size": "U", "stock": 10}])
        r = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Aprovado", "type": "VENDA",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "U", "qty": 3, "unit_price": 10}]})
        assert r.status_code == 200
        o = r.json(); CREATED["orders"].append(o["id"])
        assert o["total"] == 30 and o["number"] > 0
        assert _stock(admin, p["id"], "U") == 7
        coms = [c for c in admin.get(f"{BASE_URL}/api/commissions").json() if c["order_id"] == o["id"]]
        assert len(coms) == 1 and coms[0]["amount"] == 3

    def test_product_commission_and_linked_return_reduce_commission(self, admin):
        product = _prod(
            admin,
            "TEST_Comissao_Devolucao",
            [{"size": "M", "stock": 10}],
            commission=2.5,
        )
        sale_response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Comissao",
                "status": "Aprovado",
                "type": "VENDA",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "M",
                    "qty": 3,
                    "unit_price": 10,
                }],
            },
        )
        assert sale_response.status_code == 200, sale_response.text
        sale = sale_response.json()
        CREATED["orders"].append(sale["id"])
        assert sale["items"][0]["commission_value"] == 2.5
        commission = next(
            item for item in admin.get(f"{BASE_URL}/api/commissions").json()
            if item["order_id"] == sale["id"]
        )
        assert commission["amount"] == 7.5
        assert commission["items_count"] == 3

        fulfillment = admin.post(
            f"{BASE_URL}/api/orders/{sale['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert fulfillment.status_code == 200, fulfillment.text
        exchange_response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "type": "TROCA",
                "status": "Aprovado",
                "customer_name": "TEST_Comissao",
                "original_order_id": sale["id"],
                "returned_items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "M",
                    "qty": 1,
                    "reason": "TEST_Devolução",
                }],
            },
        )
        assert exchange_response.status_code == 200, exchange_response.text
        exchange = exchange_response.json()
        CREATED["orders"].append(exchange["id"])
        exchange_fulfillment = admin.post(
            f"{BASE_URL}/api/orders/{exchange['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert exchange_fulfillment.status_code == 200, exchange_fulfillment.text

        updated_commission = next(
            item for item in admin.get(f"{BASE_URL}/api/commissions").json()
            if item["order_id"] == sale["id"]
        )
        assert updated_commission["amount"] == 5
        assert updated_commission["items_count"] == 2
        assert not [
            item for item in admin.get(f"{BASE_URL}/api/commissions").json()
            if item["order_id"] == exchange["id"]
        ]

    def test_vendor_signatures_are_only_returned_by_detail_endpoint(self, admin):
        signature = "data:image/png;base64,Zm9v"
        created = admin.post(
            f"{BASE_URL}/api/vendors",
            json={"name": "TEST_Assinatura", "signature": signature},
        )
        assert created.status_code == 200, created.text
        vendor_id = created.json()["id"]
        try:
            listing = admin.get(f"{BASE_URL}/api/vendors")
            assert listing.status_code == 200
            listed_vendor = next(item for item in listing.json() if item["id"] == vendor_id)
            assert "signature" not in listed_vendor

            detail = admin.get(f"{BASE_URL}/api/vendors/{vendor_id}")
            assert detail.status_code == 200
            assert detail.json()["signature"] == signature
        finally:
            admin.delete(f"{BASE_URL}/api/vendors/{vendor_id}")

    def test_orcamento_to_aprovado_once(self, admin):
        p = _prod(admin, "TEST_Mochila", [{"size": "U", "stock": 5}])
        o = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Orçamento",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "U", "qty": 2, "unit_price": 10}]}).json()
        CREATED["orders"].append(o["id"])
        assert _stock(admin, p["id"], "U") == 5
        admin.put(f"{BASE_URL}/api/orders/{o['id']}", json={**o, "status": "Aprovado"})
        admin.put(f"{BASE_URL}/api/orders/{o['id']}", json={**o, "status": "Entregue"})
        assert _stock(admin, p["id"], "U") == 3
        coms = [c for c in admin.get(f"{BASE_URL}/api/commissions").json() if c["order_id"] == o["id"]]
        assert len(coms) == 1 and coms[0]["amount"] == 2

    def test_retirada_lanca_estoque_uma_unica_vez(self, admin):
        p = _prod(admin, "TEST_Bota", [{"size": "42", "stock": 5}])
        o = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Aprovado",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "42", "qty": 2, "unit_price": 10}]}).json()
        CREATED["orders"].append(o["id"])

        response = admin.post(f"{BASE_URL}/api/orders/{o['id']}/fulfill", json={"delivery_type": "RETIRADA"})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "Retirado"
        assert _stock(admin, p["id"], "42") == 3
        movements = [m for m in admin.get(f"{BASE_URL}/api/stock_movements").json() if m.get("order_id") == o["id"]]
        assert len(movements) == 1 and movements[0]["kind"] == "SAIDA"

        repeated = admin.post(f"{BASE_URL}/api/orders/{o['id']}/fulfill", json={"delivery_type": "RETIRADA"})
        assert repeated.status_code == 400
        assert _stock(admin, p["id"], "42") == 3

    def test_usuario_nao_admin_precisa_assinatura_para_concluir(self, admin):
        created_user = admin.post(
            f"{BASE_URL}/api/auth/users",
            json={
                "email": f"test_assinatura_{uuid.uuid4().hex[:8]}@lokal.com",
                "password": "vend12345678",
                "name": "TEST_Vendedor",
                "role": "vendedor",
            },
        )
        assert created_user.status_code == 200, created_user.text
        CREATED["users"].append(created_user.json()["id"])
        login = requests.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": created_user.json()["email"], "password": "vend12345678"},
        )
        assert login.status_code == 200, login.text
        vendor = requests.Session()
        vendor.headers["Authorization"] = f"Bearer {login.json()['access_token']}"

        product = _prod(admin, "TEST_Assinatura", [{"size": "U", "stock": 2}])
        order_response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Assinatura",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 1,
                    "unit_price": 10,
                }],
            },
        )
        assert order_response.status_code == 200, order_response.text
        order = order_response.json()
        CREATED["orders"].append(order["id"])

        without_signature = vendor.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert without_signature.status_code == 400
        assert _stock(admin, product["id"], "U") == 1

        with_signature = vendor.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={
                "delivery_type": "RETIRADA",
                "signature": "data:image/png;base64,Zm9v",
            },
        )
        assert with_signature.status_code == 200, with_signature.text
        assert _stock(admin, product["id"], "U") == 1

    def test_entrega_por_transportadora_baixa_estoque_sem_viagem(self, admin):
        p = _prod(admin, "TEST_Casaco", [{"size": "M", "stock": 4}])
        o = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Aprovado",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "M", "qty": 1, "unit_price": 25}]}).json()
        CREATED["orders"].append(o["id"])

        response = admin.post(f"{BASE_URL}/api/orders/{o['id']}/fulfill", json={"delivery_type": "CORREIO"})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "Entregue"
        assert response.json()["delivery_type"] == "CORREIO"
        assert _stock(admin, p["id"], "M") == 3
        trips = [expense for expense in admin.get(f"{BASE_URL}/api/expenses").json() if expense.get("order_id") == o["id"]]
        assert trips == []

    def test_reabrir_pedido_remove_viagem_e_atualiza_fechamento(self, admin):
        product = _prod(admin, "TEST_Rota_ao_Reabrir", [{"size": "U", "stock": 3}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Cliente_Rota_Livre",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 1,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        customer = next(
            item for item in admin.get(f"{BASE_URL}/api/customers").json()
            if item["id"] == order["customer_id"]
        )
        CREATED["customers"].append(customer["id"])
        assert customer["name"] == "TEST_Cliente_Rota_Livre"

        separated = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert separated.status_code == 200, separated.text
        assert _stock(admin, product["id"], "U") == 2
        delivered = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "ENTREGA"},
        )
        assert delivered.status_code == 200, delivered.text
        trips = [
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("order_id") == order["id"]
        ]
        assert len(trips) == 1

        report = admin.post(f"{BASE_URL}/api/dashboard/close-day")
        assert report.status_code == 200, report.text
        assert any(
            expense.get("order_id") == order["id"]
            for expense in report.json()["expenses"]
        )

        reopened = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Separado"},
        )
        assert reopened.status_code == 200, reopened.text
        assert _stock(admin, product["id"], "U") == 2
        assert not [
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("order_id") == order["id"]
        ]
        refreshed_report = admin.get(
            f"{BASE_URL}/api/dashboard/closures/{report.json()['date']}"
        )
        assert refreshed_report.status_code == 200, refreshed_report.text
        assert not [
            expense for expense in refreshed_report.json()["expenses"]
            if expense.get("order_id") == order["id"]
        ]

        delivered_again = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "ENTREGA"},
        )
        assert delivered_again.status_code == 200, delivered_again.text
        assert len([
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("order_id") == order["id"]
        ]) == 1
        redelivery_report = admin.get(
            f"{BASE_URL}/api/dashboard/closures/{report.json()['date']}"
        )
        assert redelivery_report.status_code == 200, redelivery_report.text
        assert any(
            expense.get("order_id") == order["id"]
            for expense in redelivery_report.json()["expenses"]
        )

        cancelled = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled.status_code == 200, cancelled.text
        assert _stock(admin, product["id"], "U") == 3
        assert not [
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("order_id") == order["id"]
        ]
        final_report = admin.get(
            f"{BASE_URL}/api/dashboard/closures/{report.json()['date']}"
        )
        assert final_report.status_code == 200, final_report.text
        assert not [
            expense for expense in final_report.json()["expenses"]
            if expense.get("order_id") == order["id"]
        ]

    def test_excluir_viagem_vinculada_ao_pedido_atualiza_km_e_fechamento(self, admin):
        customer_response = admin.post(
            f"{BASE_URL}/api/customers",
            json={
                "name": f"TEST_Cliente_Excluir_Viagem_{uuid.uuid4().hex[:6]}",
                "address": "Rua da Teste",
                "distance_km": 12,
            },
        )
        assert customer_response.status_code == 200, customer_response.text
        customer = customer_response.json()
        CREATED["customers"].append(customer["id"])
        vehicle_response = admin.post(
            f"{BASE_URL}/api/vehicles",
            json={
                "name": f"TEST_Veiculo_Excluir_Viagem_{uuid.uuid4().hex[:6]}",
                "current_km": 100,
            },
        )
        assert vehicle_response.status_code == 200, vehicle_response.text
        vehicle = vehicle_response.json()
        CREATED["vehicles"].append(vehicle["id"])
        product = _prod(admin, "TEST_Produto_Excluir_Viagem", [{"size": "U", "stock": 2}])
        order_response = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_id": customer["id"],
                "customer_name": customer["name"],
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 1,
                    "unit_price": 10,
                }],
            },
        )
        assert order_response.status_code == 200, order_response.text
        order = order_response.json()
        CREATED["orders"].append(order["id"])
        delivered = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "ENTREGA", "vehicle_id": vehicle["id"]},
        )
        assert delivered.status_code == 200, delivered.text
        trips = [
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("order_id") == order["id"]
        ]
        assert len(trips) == 1
        trip = trips[0]
        assert trip["km"] == 24
        report = admin.post(f"{BASE_URL}/api/dashboard/close-day")
        assert report.status_code == 200, report.text
        assert any(expense.get("id") == trip["id"] for expense in report.json()["expenses"])

        deleted = admin.delete(f"{BASE_URL}/api/expenses/{trip['id']}")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["deleted"] == 1
        assert not [
            expense for expense in admin.get(f"{BASE_URL}/api/expenses").json()
            if expense.get("id") == trip["id"]
        ]
        updated_vehicle = next(
            item for item in admin.get(f"{BASE_URL}/api/vehicles").json()
            if item["id"] == vehicle["id"]
        )
        assert updated_vehicle["current_km"] == 100
        updated_report = admin.get(
            f"{BASE_URL}/api/dashboard/closures/{report.json()['date']}"
        )
        assert updated_report.status_code == 200, updated_report.text
        assert not any(
            expense.get("id") == trip["id"]
            for expense in updated_report.json()["expenses"]
        )

    def test_admin_altera_status_e_sincroniza_estoque(self, admin):
        p = _prod(admin, "TEST_Coturno", [{"size": "40", "stock": 5}])
        o = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Aprovado",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "40", "qty": 2, "unit_price": 10}],
                                                        "returned_items": [{"product_id": p["id"], "name": p["name"], "size": "40", "qty": 1, "reason": "TEST_troca"}]}).json()
        CREATED["orders"].append(o["id"])

        completed = admin.put(f"{BASE_URL}/api/orders/{o['id']}", json={**o, "status": "Retirado"})
        assert completed.status_code == 200, completed.text
        assert _stock(admin, p["id"], "40") == 4
        movements = [m for m in admin.get(f"{BASE_URL}/api/stock_movements").json() if m.get("order_id") == o["id"]]
        assert sorted((movement["kind"], movement["qty"]) for movement in movements) == [("ENTRADA", 1), ("SAIDA", 2)]

        reopened = admin.put(f"{BASE_URL}/api/orders/{o['id']}", json={**completed.json(), "status": "Separado"})
        assert reopened.status_code == 200, reopened.text
        assert _stock(admin, p["id"], "40") == 4
        movements = [m for m in admin.get(f"{BASE_URL}/api/stock_movements").json() if m.get("order_id") == o["id"]]
        assert sorted((movement["kind"], movement["qty"]) for movement in movements) == [
            ("ENTRADA", 1), ("SAIDA", 2),
        ]

    def test_sync_anotado_order_reverses_stale_stock_movement(self, admin):
        from pymongo import MongoClient

        product = _prod(admin, "TEST_Sincronizar_Separado", [{"size": "U", "stock": 5}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Sincronizar_Separado",
                "status": "Anotado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            sizes = database.products.find_one({"id": product["id"]})["sizes"]
            sizes[0]["stock"] = 3
            database.products.update_one({"id": product["id"]}, {"$set": {"sizes": sizes}})
            database.stock_movements.insert_one({
                "id": uuid.uuid4().hex,
                "product_id": product["id"],
                "product_name": product["name"],
                "size": "U",
                "qty": 2,
                "kind": "SAIDA",
                "reason": f"VENDA pedido #{order['number']}",
                "order_id": order["id"],
                "created_at": "2025-01-01T00:00:00+00:00",
            })

        synchronized = admin.post(f"{BASE_URL}/api/orders/{order['id']}/sync-stock-status")
        assert synchronized.status_code == 200, synchronized.text
        assert synchronized.json()["status"] == "Anotado"
        assert synchronized.json()["stock_applied"] is False
        assert _stock(admin, product["id"], "U") == 5
        movements = [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        assert sorted(movement["kind"] for movement in movements) == ["ESTORNO", "SAIDA"]
        assert all(
            movement.get("reversed_at") or movement["kind"] == "ESTORNO"
            for movement in movements
        )

    def test_sync_separated_order_reverses_legacy_empty_size_from_original_stock_size(self, admin):
        from pymongo import MongoClient

        product = _prod(
            admin,
            "TEST_Sincronizar_Tamanho_Legado",
            [{"size": "", "stock": 4}, {"size": "-", "stock": 0}],
        )
        with MongoClient(os.environ["MONGO_URL"]) as client:
            client[os.environ["DB_NAME"]].products.update_one(
                {"id": product["id"], "sizes.size": "-"},
                {"$set": {"sizes.$.stock": -2}},
            )
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Sincronizar_Tamanho_Legado",
                "status": "Anotado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        with MongoClient(os.environ["MONGO_URL"]) as client:
            client[os.environ["DB_NAME"]].stock_movements.insert_one({
                "id": uuid.uuid4().hex,
                "product_id": product["id"],
                "product_name": product["name"],
                "size": "",
                "qty": 2,
                "kind": "SAIDA",
                "reason": f"VENDA pedido #{order['number']}",
                "order_id": order["id"],
                "created_at": "2025-01-01T00:00:00+00:00",
            })

        synchronized = admin.post(f"{BASE_URL}/api/orders/{order['id']}/sync-stock-status")
        assert synchronized.status_code == 200, synchronized.text
        product_after = next(
            item for item in admin.get(f"{BASE_URL}/api/products").json()
            if item["id"] == product["id"]
        )
        assert product_after["sizes"] == [
            {"size": "", "stock": 4, "stock_min": 0},
            {"size": "-", "stock": 0, "stock_min": 0},
        ]
        movements = [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        assert movements
        assert all(
            movement.get("reversed_at") or movement["kind"] == "ESTORNO"
            for movement in movements
        )

    def test_repair_completed_legacy_empty_size_moves_stock_to_correct_variant(self, admin):
        from pymongo import MongoClient

        product = _prod(
            admin,
            "TEST_Corrigir_Tamanho_Legado_Entregue",
            [{"size": "", "stock": 4}, {"size": "-", "stock": 0}],
        )
        with MongoClient(os.environ["MONGO_URL"]) as client:
            client[os.environ["DB_NAME"]].products.update_one(
                {"id": product["id"], "sizes.size": "-"},
                {"$set": {"sizes.$.stock": -2}},
            )
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Corrigir_Tamanho_Legado_Entregue",
                "status": "Anotado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            database.orders.update_one(
                {"id": order["id"]},
                {"$set": {"status": "Entregue", "stock_applied": True}},
            )
            database.stock_movements.insert_one({
                "id": uuid.uuid4().hex,
                "product_id": product["id"],
                "product_name": product["name"],
                "size": "",
                "qty": 2,
                "kind": "SAIDA",
                "reason": f"VENDA pedido #{order['number']}",
                "order_id": order["id"],
                "created_at": "2025-01-01T00:00:00+00:00",
            })

        repaired = admin.post(f"{BASE_URL}/api/orders/{order['id']}/repair-stock")
        assert repaired.status_code == 200, repaired.text
        product_after = next(
            item for item in admin.get(f"{BASE_URL}/api/products").json()
            if item["id"] == product["id"]
        )
        assert product_after["sizes"] == [
            {"size": "", "stock": 2, "stock_min": 0},
            {"size": "-", "stock": 0, "stock_min": 0},
        ]
        movement = next(
            item for item in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if item.get("order_id") == order["id"]
            and item["kind"] == "SAIDA"
            and not item.get("reversed_at")
        )
        assert movement["stock_size"] == ""

    def test_cancelamento_reverte_saida_e_devolucao_de_pedido_concluido(self, admin):
        product = _prod(admin, "TEST_Cancelamento", [{"size": "U", "stock": 5}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Cancelamento",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
                "returned_items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 1,
                    "reason": "TEST_devolucao",
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])
        assert _stock(admin, product["id"], "U") == 4

        completed = admin.post(
            f"{BASE_URL}/api/orders/{order['id']}/fulfill",
            json={"delivery_type": "RETIRADA"},
        )
        assert completed.status_code == 200, completed.text
        assert _stock(admin, product["id"], "U") == 4

        cancelled = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.json()["status"] == "Cancelado"
        # Cancelar desfaz a operação inteira: volta a saída e sai a
        # devolução, retornando ao saldo de antes do pedido.
        assert _stock(admin, product["id"], "U") == 5
        movements = [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]
        assert sorted(movement["kind"] for movement in movements) == [
            "ENTRADA", "ESTORNO", "ESTORNO", "SAIDA",
        ]
        originals = [m for m in movements if m["kind"] != "ESTORNO"]
        reversals = [m for m in movements if m["kind"] == "ESTORNO"]
        assert all(movement.get("reversed_at") for movement in originals)
        assert {movement.get("reversal_of") for movement in reversals} == {
            movement["id"] for movement in originals
        }

        repeated_cancel = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Cancelado"},
        )
        assert repeated_cancel.status_code == 200, repeated_cancel.text
        assert _stock(admin, product["id"], "U") == 5
        assert len([
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]) == len(movements)

        separated_order = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Cancelamento_sem_saida",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "U",
                    "qty": 2,
                    "unit_price": 10,
                }],
            },
        )
        assert separated_order.status_code == 200, separated_order.text
        separated = separated_order.json()
        CREATED["orders"].append(separated["id"])
        assert _stock(admin, product["id"], "U") == 3
        cancelled_separated = admin.put(
            f"{BASE_URL}/api/orders/{separated['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled_separated.status_code == 200, cancelled_separated.text
        assert _stock(admin, product["id"], "U") == 5
        separated_movements = [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == separated["id"]
        ]
        assert sorted(movement["kind"] for movement in separated_movements) == [
            "ESTORNO", "SAIDA",
        ]

    def test_desmontagem_farda(self, admin):
        calca = _prod(admin, "TEST_CALÇA CAMUFLADA", [{"size": "M", "stock": 0}])
        gandola = _prod(admin, "TEST_GANDOLA CAMUFLADA", [{"size": "M", "stock": 0}])
        farda = _prod(
            admin,
            "TEST_FARDA CAMUFLADA",
            [{"size": "M", "stock": 1}],
            linked_ids=[calca["id"], gandola["id"]],
        )
        created = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Separado",
                                                        "items": [{"product_id": calca["id"], "name": calca["name"], "size": "M", "qty": 1, "unit_price": 100}]}).json()
        CREATED["orders"].append(created["id"])
        assert _stock(admin, farda["id"], "M") == 0
        assert _stock(admin, calca["id"], "M") == 0
        assert _stock(admin, gandola["id"], "M") == 1

        completed = admin.put(
            f"{BASE_URL}/api/orders/{created['id']}",
            json={"status": "Entregue"},
        )
        assert completed.status_code == 200, completed.text
        assert _stock(admin, farda["id"], "M") == 0
        assert _stock(admin, calca["id"], "M") == 0
        assert _stock(admin, gandola["id"], "M") == 1
        od = next(x for x in admin.get(f"{BASE_URL}/api/orders").json() if x["id"] == created["id"])
        assert any("FARDA" in l for l in od.get("log", []))
        order_movements = [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == created["id"]
        ]
        assert sorted((movement["kind"], movement["product_id"], movement["qty"]) for movement in order_movements) == sorted([
            ("DESMONTAGEM_SAIDA", farda["id"], 1),
            ("DESMONTAGEM_ENTRADA", calca["id"], 1),
            ("DESMONTAGEM_ENTRADA", gandola["id"], 1),
            ("SAIDA", calca["id"], 1),
        ])

    def test_invalid_stock_item_does_not_complete_order_or_lock_application(self, admin):
        product = _prod(admin, "TEST_Tamanho_Invalido_Entrega", [{"size": "M", "stock": 2}])
        created = admin.post(
            f"{BASE_URL}/api/orders",
            json={
                "customer_name": "TEST_Tamanho_Invalido_Entrega",
                "status": "Separado",
                "items": [{
                    "product_id": product["id"],
                    "name": product["name"],
                    "size": "PP",
                    "qty": 1,
                    "unit_price": 10,
                }],
            },
        )
        assert created.status_code == 200, created.text
        order = created.json()
        CREATED["orders"].append(order["id"])

        rejected = admin.put(
            f"{BASE_URL}/api/orders/{order['id']}",
            json={"status": "Entregue"},
        )
        assert rejected.status_code == 400
        current_order = admin.get(f"{BASE_URL}/api/orders/{order['id']}").json()
        assert current_order["status"] == "Separado"
        assert current_order["stock_applied"] is False
        assert _stock(admin, product["id"], "M") == 2
        assert not [
            movement
            for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
            if movement.get("order_id") == order["id"]
        ]

    def test_troca_linked_and_avulsa(self, admin):
        p = _prod(admin, "TEST_Camiseta", [{"size": "G", "stock": 5}, {"size": "M", "stock": 5}])
        v = admin.post(f"{BASE_URL}/api/orders", json={"customer_name": "TEST_Cli", "status": "Separado",
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "G", "qty": 1, "unit_price": 50}]}).json()
        CREATED["orders"].append(v["id"])
        original_fulfillment = admin.post(f"{BASE_URL}/api/orders/{v['id']}/fulfill", json={"delivery_type": "RETIRADA"})
        assert original_fulfillment.status_code == 200, original_fulfillment.text
        assert _stock(admin, p["id"], "G") == 4
        t_response = admin.post(f"{BASE_URL}/api/orders", json={"type": "TROCA", "status": "Separado", "customer_name": "TEST_Cli",
                                                        "original_order_id": v["id"],
                                                        "items": [{"product_id": p["id"], "name": p["name"], "size": "M", "qty": 1, "unit_price": 50}],
                                                        "returned_items": [{"product_id": p["id"], "name": p["name"], "size": "G", "qty": 1, "reason": "tamanho"}]})
        assert t_response.status_code == 200, t_response.text
        t = t_response.json()
        CREATED["orders"].append(t["id"])
        assert t["original_order_id"] == v["id"]
        exchange_fulfillment = admin.post(f"{BASE_URL}/api/orders/{t['id']}/fulfill", json={"delivery_type": "RETIRADA"})
        assert exchange_fulfillment.status_code == 200, exchange_fulfillment.text
        assert _stock(admin, p["id"], "G") == 5
        assert _stock(admin, p["id"], "M") == 4
        exchange_movements = [m for m in admin.get(f"{BASE_URL}/api/stock_movements").json() if m.get("order_id") == t["id"]]
        assert sorted((movement["kind"], movement["size"], movement["qty"]) for movement in exchange_movements) == [
            ("ENTRADA", "G", 1), ("SAIDA", "M", 1),
        ]
        return_response = admin.post(f"{BASE_URL}/api/orders", json={"type": "DEVOLUCAO", "status": "Separado", "customer_name": "TEST_Cli", "avulsa": True,
                                                        "items": [], "returned_items": [{"product_id": p["id"], "name": p["name"], "size": "M", "qty": 1}]})
        assert return_response.status_code == 200, return_response.text
        d = return_response.json()
        CREATED["orders"].append(d["id"])
        assert d["avulsa"] is True
        return_fulfillment = admin.post(f"{BASE_URL}/api/orders/{d['id']}/fulfill", json={"delivery_type": "RETIRADA"})
        assert return_fulfillment.status_code == 200, return_fulfillment.text
        assert _stock(admin, p["id"], "M") == 5
        return_movements = [m for m in admin.get(f"{BASE_URL}/api/stock_movements").json() if m.get("order_id") == d["id"]]
        assert len(return_movements) == 1 and return_movements[0]["kind"] == "ENTRADA"
        # no commission for troca
        assert not [c for c in admin.get(f"{BASE_URL}/api/commissions").json() if c["order_id"] == t["id"]]


# --- Generic CRUD ---
@pytest.mark.parametrize("coll,payload", [
    ("customers", {"name": "TEST_Loja X", "nome_guerra": "Silva"}),
    ("categories", {"name": "TEST_Cat", "color": "#000000"}),
    ("suppliers", {"name": "TEST_Forn", "cnpj": "00"}),
    ("expenses", {"type": "VIAGEM", "description": "TEST_Viagem", "fuel_cost": 100, "toll_cost": 20, "route": "RJ-SP"}),
    ("expenses", {"type": "MANUTENCAO", "description": "TEST_Oleo", "amount": 50, "plate": "ABC1D23"}),
    ("expenses", {"type": "INSUMO", "description": "TEST_Linha", "amount": 10}),
])
def test_crud(admin, coll, payload):
    r = admin.post(f"{BASE_URL}/api/{coll}", json=payload)
    assert r.status_code == 200, r.text
    i = r.json()["id"]
    g = admin.get(f"{BASE_URL}/api/{coll}/{i}")
    assert g.status_code == 200 and g.json()["description" if coll == "expenses" else "name"].startswith("TEST_")
    u = admin.put(f"{BASE_URL}/api/{coll}/{i}", json={"notes": "upd"} if coll == "suppliers" else {"name": "TEST_upd"} if coll != "expenses" else {"description": "TEST_upd"})
    assert u.status_code == 200
    d = admin.delete(f"{BASE_URL}/api/{coll}/{i}")
    assert d.json()["deleted"] == 1
    assert admin.get(f"{BASE_URL}/api/{coll}/{i}").status_code == 404


def test_financial_payments_include_expenses_and_commissions_and_update_status(admin):
    expense_id = str(uuid.uuid4())
    delivery_expense_id = str(uuid.uuid4())
    commission_id = str(uuid.uuid4())
    linked_order_id = str(uuid.uuid4())
    created_at = "2026-03-01T12:00:00+00:00"
    with MongoClient(os.environ["MONGO_URL"]) as client:
        database = client[os.environ["DB_NAME"]]
        database.expenses.insert_one({
            "id": expense_id,
            "type": "VIAGEM",
            "description": "TEST_Pagamento viagem",
            "date": created_at,
            "amount": 10,
            "fuel_cost": 20,
            "toll_cost": 5,
            "daily_allowance": 15,
            "route": "TEST-RJ-SP",
            "paid": False,
        })
        database.expenses.insert_one({
            "id": delivery_expense_id,
            "type": "VIAGEM",
            "description": "TEST_Entrega interna",
            "date": created_at,
            "amount": 100,
            "fuel_cost": 50,
            "order_id": linked_order_id,
            "paid": False,
        })
        database.commissions.insert_one({
            "id": commission_id,
            "order_id": str(uuid.uuid4()),
            "order_number": 999999,
            "vendor_name": "TEST_Vendedor",
            "amount": 8,
            "paid": False,
            "created_at": created_at,
        })

    try:
        response = admin.get(f"{BASE_URL}/api/finance/payments")
        assert response.status_code == 200, response.text
        payments_by_id = {payment["id"]: payment for payment in response.json()}
        assert delivery_expense_id not in payments_by_id
        assert payments_by_id[expense_id]["amount"] == 50
        assert payments_by_id[expense_id]["daily_allowance"] == 15
        assert payments_by_id[expense_id]["type"] == "VIAGEM"
        assert payments_by_id[commission_id]["type"] == "COMISSAO"
        assert payments_by_id[commission_id]["amount"] == 8

        legacy_update = admin.put(
            f"{BASE_URL}/api/commissions/{commission_id}",
            json={"paid": True},
        )
        assert legacy_update.status_code == 200, legacy_update.text
        assert legacy_update.json()["paid"] is False

        updated = admin.post(
            f"{BASE_URL}/api/finance/payments/status",
            json={"expense_ids": [expense_id], "commission_ids": [commission_id], "paid": True},
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["updated"] == {"expenses": 1, "commissions": 1}
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            assert database.expenses.find_one({"id": expense_id})["paid"] is True
            assert database.expenses.find_one({"id": expense_id})["paid_at"]
            assert database.commissions.find_one({"id": commission_id})["paid"] is True

        reopened = admin.post(
            f"{BASE_URL}/api/finance/payments/status",
            json={"expense_ids": [expense_id], "commission_ids": [commission_id], "paid": False},
        )
        assert reopened.status_code == 200, reopened.text
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            expense = database.expenses.find_one({"id": expense_id})
            commission = database.commissions.find_one({"id": commission_id})
            assert expense["paid"] is False and "paid_at" not in expense
            assert commission["paid"] is False and "paid_at" not in commission

        legacy_paid = admin.post(
            f"{BASE_URL}/api/commissions/mark_paid",
            json={"ids": [commission_id]},
        )
        assert legacy_paid.status_code == 200, legacy_paid.text
        with MongoClient(os.environ["MONGO_URL"]) as client:
            commission = client[os.environ["DB_NAME"]].commissions.find_one({"id": commission_id})
            assert commission["paid"] is True and commission["paid_at"]
    finally:
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            database.expenses.delete_one({"id": expense_id})
            database.expenses.delete_one({"id": delivery_expense_id})
            database.commissions.delete_one({"id": commission_id})


def test_financial_payment_cycle_separates_confirms_and_closes(admin):
    expense_id = str(uuid.uuid4())
    outside_expense_id = str(uuid.uuid4())
    commission_id = str(uuid.uuid4())
    cycle_id = None
    try:
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            database.expenses.insert_one({
                "id": expense_id,
                "type": "INSUMO",
                "description": "TEST_Ciclo pagamento",
                "date": "2026-03-02",
                "amount": 35,
                "paid": False,
            })
            database.expenses.insert_one({
                "id": outside_expense_id,
                "type": "INSUMO",
                "description": "TEST_Ciclo fora do filtro",
                "date": "2026-03-02",
                "amount": 100,
                "paid": False,
            })
            database.commissions.insert_one({
                "id": commission_id,
                "order_id": str(uuid.uuid4()),
                "order_number": 888888,
                "vendor_name": "TEST_Ciclo vendedor",
                "amount": 15,
                "paid": False,
                "created_at": "2026-03-02T12:00:00+00:00",
            })

        expected_total = 50
        closed = admin.post(
            f"{BASE_URL}/api/finance/payment-cycles/close",
            json={"expense_ids": [expense_id], "commission_ids": [commission_id]},
        )
        assert closed.status_code == 200, closed.text
        cycle = closed.json()
        cycle_id = cycle["id"]
        assert cycle["status"] == "awaiting_payment"
        assert cycle["total"] == expected_total

        active = admin.get(f"{BASE_URL}/api/finance/payment-cycles/active")
        assert active.status_code == 200
        assert active.json()["id"] == cycle_id

        direct_update = admin.post(
            f"{BASE_URL}/api/finance/payments/status",
            json={"expense_ids": [expense_id], "commission_ids": [commission_id], "paid": True},
        )
        assert direct_update.status_code == 200
        assert direct_update.json()["updated"] == {"expenses": 0, "commissions": 0}

        confirmed = admin.post(f"{BASE_URL}/api/finance/payment-cycles/{cycle_id}/confirm")
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json()["closed"] is True
        assert confirmed.json()["total"] == expected_total

        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            expense = database.expenses.find_one({"id": expense_id})
            outside_expense = database.expenses.find_one({"id": outside_expense_id})
            commission = database.commissions.find_one({"id": commission_id})
            assert expense["paid"] is True
            assert expense["payment_cycle_status"] == "closed"
            assert outside_expense["paid"] is False
            assert "payment_cycle_id" not in outside_expense
            assert commission["paid"] is True
            assert commission["payment_cycle_status"] == "closed"

        assert admin.get(f"{BASE_URL}/api/finance/payment-cycles/active").json() is None
    finally:
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            database.expenses.delete_one({"id": expense_id})
            database.expenses.delete_one({"id": outside_expense_id})
            database.commissions.delete_one({"id": commission_id})
            if cycle_id:
                database.payment_cycles.delete_one({"id": cycle_id})


# --- Settings & dashboard ---
def test_settings_persist(admin):
    old = admin.get(f"{BASE_URL}/api/settings").json()
    r = admin.put(f"{BASE_URL}/api/settings", json={"background_color": "#E8E4D9"})
    assert r.status_code == 200 and r.json()["background_color"] == "#E8E4D9"
    assert admin.get(f"{BASE_URL}/api/settings").json()["background_color"] == "#E8E4D9"
    admin.put(f"{BASE_URL}/api/settings", json={"background_color": old.get("background_color", "#F5F5F5")})

def test_vehicle_fuels_and_trip_cost_use_settings(admin):
    old_fuel_prices = admin.get(f"{BASE_URL}/api/settings").json().get("fuel_prices", {})
    invalid_price = admin.put(
        f"{BASE_URL}/api/settings",
        json={"fuel_prices": {"Diesel": -1}},
    )
    assert invalid_price.status_code == 400, invalid_price.text
    settings_update = admin.put(
        f"{BASE_URL}/api/settings",
        json={"fuel_prices": {**old_fuel_prices, "Diesel": 6.5}},
    )
    assert settings_update.status_code == 200, settings_update.text

    vehicle_response = admin.post(
        f"{BASE_URL}/api/vehicles",
        json={
            "name": f"TEST_Combustivel_{uuid.uuid4().hex[:6]}",
            "avg_consumption": 12,
            "fuel_types": ["Gasolina", "Diesel"],
        },
    )
    assert vehicle_response.status_code == 200, vehicle_response.text
    vehicle = vehicle_response.json()
    CREATED["vehicles"].append(vehicle["id"])
    assert vehicle["fuel_types"] == ["Gasolina", "Diesel"]

    trip_response = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "VIAGEM",
            "description": "TEST_Consumo Diesel",
            "vehicle_id": vehicle["id"],
            "fuel_type": "Diesel",
            "km": 120,
        },
    )
    assert trip_response.status_code == 200, trip_response.text
    trip = trip_response.json()
    CREATED["expenses"].append(trip["id"])
    assert trip["avg_consumption"] == 12
    assert trip["fuel_liters"] == 10
    assert trip["fuel_quantity"] == 10
    assert trip["fuel_quantity_unit"] == "L"
    assert trip["fuel_price_per_liter"] == 6.5
    assert trip["fuel_cost"] == 65

    gnv_vehicle_response = admin.post(
        f"{BASE_URL}/api/vehicles",
        json={
            "name": f"TEST_GNV_{uuid.uuid4().hex[:6]}",
            "avg_consumption": 25,
            "fuel_types": ["GNV", "Gasolina"],
        },
    )
    assert gnv_vehicle_response.status_code == 200, gnv_vehicle_response.text
    gnv_vehicle = gnv_vehicle_response.json()
    CREATED["vehicles"].append(gnv_vehicle["id"])
    gnv_trip_response = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "VIAGEM",
            "description": "TEST_Consumo GNV",
            "vehicle_id": gnv_vehicle["id"],
            "fuel_type": "GNV",
            "km": 100,
            "fuel_price_per_unit": 2,
            "fuelings": [
                {"amount": 10, "price_per_unit": 2, "fuel_type": "GNV"},
                {"amount": 24, "price_per_unit": 6, "fuel_type": "Gasolina"},
            ],
        },
    )
    assert gnv_trip_response.status_code == 200, gnv_trip_response.text
    gnv_trip = gnv_trip_response.json()
    CREATED["expenses"].append(gnv_trip["id"])
    assert gnv_trip["fuel_quantity"] == 5
    assert gnv_trip["fuel_quantities"] == {
        "GNV": {"quantity": 5, "unit": "m³"},
        "Gasolina": {"quantity": 4, "unit": "L"},
    }
    assert gnv_trip["fuel_quantity_unit"] == "m³"
    assert gnv_trip["estimated_fuel_quantity"] == 4
    assert gnv_trip["fuel_liters"] == 0
    assert gnv_trip["fuel_cost"] == 34

    invalid_fuel = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "VIAGEM",
            "description": "TEST_Combustível incompatível",
            "vehicle_id": vehicle["id"],
            "fuel_type": "GNV",
            "km": 10,
        },
    )
    assert invalid_fuel.status_code == 400, invalid_fuel.text
    admin.put(f"{BASE_URL}/api/settings", json={"fuel_prices": old_fuel_prices})

def test_trip_supports_multiple_destinations_fuelings_tolls_and_allowance(admin):
    customer_response = admin.post(
        f"{BASE_URL}/api/customers",
        json={"name": f"TEST_Cliente_{uuid.uuid4().hex[:6]}", "address": "Rua A", "distance_km": 10},
    )
    supplier_response = admin.post(
        f"{BASE_URL}/api/suppliers",
        json={
            "name": f"TEST_Fornecedor_{uuid.uuid4().hex[:6]}",
            "cep": "21745590",
            "address_number": "550",
            "address": "Rua Salustiano Silva, 550, CEP 21745-590",
            "distance_km": 15,
        },
    )
    vehicle_response = admin.post(
        f"{BASE_URL}/api/vehicles",
        json={"name": f"TEST_Veiculo_{uuid.uuid4().hex[:6]}", "avg_consumption": 10, "fuel_type": "Gasolina"},
    )
    assert customer_response.status_code == 200, customer_response.text
    assert supplier_response.status_code == 200, supplier_response.text
    assert vehicle_response.status_code == 200, vehicle_response.text
    customer = customer_response.json()
    supplier = supplier_response.json()
    vehicle = vehicle_response.json()
    assert supplier["cep"] == "21745590"
    assert supplier["address_number"] == "550"
    assert supplier["address"] == "Rua Salustiano Silva, 550, CEP 21745-590"
    CREATED["customers"].append(customer["id"])
    CREATED["suppliers"].append(supplier["id"])
    CREATED["vehicles"].append(vehicle["id"])

    trip_response = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "VIAGEM",
            "description": "TEST_Rota múltipla",
            "vehicle_id": vehicle["id"],
            "destinations": [
                {"destination_type": "cliente", "destination_id": customer["id"]},
                {"destination_type": "fornecedor", "destination_id": supplier["id"]},
            ],
            "fuelings": [
                {"amount": 100, "price_per_liter": 5},
                {"amount": 60, "price_per_liter": 6},
            ],
            "tolls": [{"description": "Praça 1", "amount": 8}, {"amount": 12}],
            "daily_allowance": 50,
        },
    )
    assert trip_response.status_code == 200, trip_response.text
    trip = trip_response.json()
    CREATED["expenses"].append(trip["id"])
    assert len(trip["destinations"]) == 2
    assert trip["km"] == 50
    assert trip["route"] == "Depósito → Rua A → " + supplier["name"] + " → Depósito"
    assert trip["fuel_cost"] == 160
    assert trip["fuel_liters"] == 30
    assert trip["estimated_fuel_liters"] == 5
    assert trip["toll_cost"] == 20
    assert trip["daily_allowance"] == 50

def test_order_number_sequence_is_admin_configurable_without_decreasing(admin):
    sequence = admin.get(f"{BASE_URL}/api/orders/number-sequence")
    assert sequence.status_code == 200, sequence.text
    current_number = sequence.json()["current_number"]
    assert isinstance(current_number, int)

    unchanged = admin.put(
        f"{BASE_URL}/api/orders/number-sequence",
        json={"current_number": current_number},
    )
    assert unchanged.status_code == 200, unchanged.text
    assert unchanged.json()["current_number"] == current_number

    if current_number > 0:
        lower = admin.put(
            f"{BASE_URL}/api/orders/number-sequence",
            json={"current_number": current_number - 1},
        )
        assert lower.status_code == 400

    invalid = admin.put(
        f"{BASE_URL}/api/orders/number-sequence",
        json={"current_number": -1},
    )
    assert invalid.status_code == 422


def test_deleting_latest_order_reuses_its_number(admin):
    current_number = admin.get(f"{BASE_URL}/api/orders/number-sequence").json()["current_number"]

    order = admin.post(
        f"{BASE_URL}/api/orders",
        json={"customer_name": "TEST_Numeração", "items": [], "status": "Orçamento"},
    )
    assert order.status_code == 200, order.text
    CREATED["orders"].append(order.json()["id"])
    order_number = order.json()["number"]
    assert order_number == current_number + 1

    deleted = admin.delete(f"{BASE_URL}/api/orders/{order.json()['id']}")
    assert deleted.status_code == 200, deleted.text
    assert admin.get(f"{BASE_URL}/api/orders/number-sequence").json()["current_number"] == current_number

    replacement = admin.post(
        f"{BASE_URL}/api/orders",
        json={"customer_name": "TEST_Numeração", "items": [], "status": "Orçamento"},
    )
    assert replacement.status_code == 200, replacement.text
    CREATED["orders"].append(replacement.json()["id"])
    assert replacement.json()["number"] == order_number

    deleted_replacement = admin.delete(f"{BASE_URL}/api/orders/{replacement.json()['id']}")
    assert deleted_replacement.status_code == 200, deleted_replacement.text
    assert admin.get(f"{BASE_URL}/api/orders/number-sequence").json()["current_number"] == current_number


def test_dashboard(admin):
    r = admin.get(f"{BASE_URL}/api/dashboard")
    assert r.status_code == 200
    d = r.json()
    for k in ("totals_by_cat", "orders_today", "pending", "chart", "low_stock", "commission_month"):
        assert k in d
    assert "Fardamento" in d["totals_by_cat"] and len(d["chart"]) == 7


def test_vendor_login_assignment(admin):
    vendor_response = admin.post(
        f"{BASE_URL}/api/vendors",
        json={"name": f"TEST_Vendedor_{uuid.uuid4().hex[:6]}"},
    )
    assert vendor_response.status_code == 200, vendor_response.text
    vendor_id = vendor_response.json()["id"]
    user_id = None
    try:
        user_response = admin.post(
            f"{BASE_URL}/api/auth/users",
            json={
                "email": f"test_vinculo_{uuid.uuid4().hex[:6]}@lokal.com",
                "password": "seller123456",
                "name": "TEST_Vendedor_Login",
                "role": "vendedor",
                "vendor_id": vendor_id,
            },
        )
        assert user_response.status_code == 200, user_response.text
        user_id = user_response.json()["id"]
        assert user_response.json()["vendor_id"] == vendor_id

        duplicate_response = admin.post(
            f"{BASE_URL}/api/auth/users",
            json={
                "email": f"test_vinculo_dup_{uuid.uuid4().hex[:6]}@lokal.com",
                "password": "seller123456",
                "name": "TEST_Vendedor_Duplicado",
                "role": "vendedor",
                "vendor_id": vendor_id,
            },
        )
        assert duplicate_response.status_code == 400
    finally:
        if user_id:
            admin.delete(f"{BASE_URL}/api/auth/users/{user_id}")
        admin.delete(f"{BASE_URL}/api/vendors/{vendor_id}")


def test_dashboard_event_flow(admin):
    response = admin.post(
        f"{BASE_URL}/api/dashboard/events",
        json={
            "title": f"TEST_Evento_{uuid.uuid4().hex[:6]}",
            "description": "Aviso de teste",
            "event_date": "2030-01-02",
        },
    )
    assert response.status_code == 200, response.text
    event = response.json()
    try:
        assert event["event_date"] == "2030-01-02"
        events_response = admin.get(f"{BASE_URL}/api/dashboard/events")
        assert events_response.status_code == 200, events_response.text
        assert event["id"] in {item["id"] for item in events_response.json()}
        archived_response = admin.patch(
            f"{BASE_URL}/api/dashboard/events/{event['id']}",
            json={"archived": True},
        )
        assert archived_response.status_code == 200, archived_response.text
        assert archived_response.json()["archived"] is True
        archived_events = admin.get(f"{BASE_URL}/api/dashboard/events").json()
        assert next(item for item in archived_events if item["id"] == event["id"])["archived"] is True
    finally:
        admin.delete(f"{BASE_URL}/api/dashboard/events/{event['id']}")

def test_dashboard_pending_can_be_archived_for_current_account(admin):
    response = admin.post(
        f"{BASE_URL}/api/dashboard/events",
        json={
            "title": f"TEST_Pendencia_{uuid.uuid4().hex[:6]}",
            "description": "Confirmação de arquivamento",
            "event_date": "2030-01-02",
        },
    )
    assert response.status_code == 200, response.text
    event = response.json()
    try:
        pending_id = f"event:{event['id']}"
        pending = admin.get(f"{BASE_URL}/api/dashboard/pending")
        assert pending.status_code == 200, pending.text
        assert pending_id in {item["id"] for item in pending.json()["items"]}

        archived = admin.post(
            f"{BASE_URL}/api/dashboard/pending/{pending_id}/archive"
        )
        assert archived.status_code == 200, archived.text
        assert archived.json() == {"archived": True}

        board_events = admin.get(f"{BASE_URL}/api/dashboard/events")
        assert board_events.status_code == 200, board_events.text
        assert next(item for item in board_events.json() if item["id"] == event["id"])["archived"] is True

        remaining = admin.get(f"{BASE_URL}/api/dashboard/pending")
        assert remaining.status_code == 200, remaining.text
        assert pending_id not in {item["id"] for item in remaining.json()["items"]}

        repeated_archive = admin.post(
            f"{BASE_URL}/api/dashboard/pending/{pending_id}/archive"
        )
        assert repeated_archive.status_code == 200, repeated_archive.text
    finally:
        admin.delete(f"{BASE_URL}/api/dashboard/events/{event['id']}")

def test_seller_can_archive_dashboard_announcement_from_pending(admin):
    created_user = admin.post(
        f"{BASE_URL}/api/auth/users",
        json={
            "email": f"test_archive_event_{uuid.uuid4().hex[:8]}@lokal.com",
            "password": "event1234567",
            "name": "TEST_Archive_Event_Seller",
            "role": "vendedor",
        },
    )
    assert created_user.status_code == 200, created_user.text
    user = created_user.json()
    CREATED["users"].append(user["id"])
    event_response = admin.post(
        f"{BASE_URL}/api/dashboard/events",
        json={
            "title": f"TEST_Aviso_vendedor_{uuid.uuid4().hex[:6]}",
            "description": "Arquivamento pelo aviso de pendências",
            "event_date": "2030-01-02",
        },
    )
    assert event_response.status_code == 200, event_response.text
    event = event_response.json()
    try:
        login = requests.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": user["email"], "password": "event1234567"},
        )
        assert login.status_code == 200, login.text
        seller = requests.Session()
        seller.headers["Authorization"] = "Bearer " + login.json()["access_token"]

        pending_id = f"event:{event['id']}"
        pending = seller.get(f"{BASE_URL}/api/dashboard/pending")
        assert pending.status_code == 200, pending.text
        assert pending_id in {item["id"] for item in pending.json()["items"]}

        archived = seller.post(
            f"{BASE_URL}/api/dashboard/pending/{pending_id}/archive"
        )
        assert archived.status_code == 200, archived.text
        assert archived.json() == {"archived": True}

        dashboard_events = admin.get(f"{BASE_URL}/api/dashboard/events")
        assert dashboard_events.status_code == 200, dashboard_events.text
        assert next(item for item in dashboard_events.json() if item["id"] == event["id"])["archived"] is True
    finally:
        admin.delete(f"{BASE_URL}/api/dashboard/events/{event['id']}")

def test_seller_can_set_order_status_to_separated_or_cancelled(admin):
    created_user = admin.post(
        f"{BASE_URL}/api/auth/users",
        json={
            "email": f"test_order_status_{uuid.uuid4().hex[:8]}@lokal.com",
            "password": "status123456",
            "name": "TEST_Order_Status_Seller",
            "role": "vendedor",
        },
    )
    assert created_user.status_code == 200, created_user.text
    user = created_user.json()
    CREATED["users"].append(user["id"])
    order_response = admin.post(
        f"{BASE_URL}/api/orders",
        json={"customer_name": "TEST_Status_Vendedor", "items": []},
    )
    assert order_response.status_code == 200, order_response.text
    order = order_response.json()
    CREATED["orders"].append(order["id"])
    login = requests.post(
        f"{BASE_URL}/api/auth/login",
        json={"email": user["email"], "password": "status123456"},
    )
    assert login.status_code == 200, login.text
    seller = requests.Session()
    seller.headers["Authorization"] = "Bearer " + login.json()["access_token"]

    separated = seller.put(
        f"{BASE_URL}/api/orders/{order['id']}",
        json={"status": "Separado"},
    )
    assert separated.status_code == 200, separated.text
    assert separated.json()["status"] == "Separado"

    cancelled = seller.put(
        f"{BASE_URL}/api/orders/{order['id']}",
        json={"status": "Cancelado"},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "Cancelado"

    invalid_status = seller.put(
        f"{BASE_URL}/api/orders/{order['id']}",
        json={"status": "Anotado"},
    )
    assert invalid_status.status_code == 403
    preserve_stock = seller.put(
        f"{BASE_URL}/api/orders/{order['id']}",
        json={"status": "Anotado", "preserve_stock": True},
    )
    assert preserve_stock.status_code == 403

@pytest.mark.parametrize("role", ["vendedor", "visualizador"])
def test_non_admin_users_can_register_dashboard_events(admin, role):
    created_user = admin.post(
        f"{BASE_URL}/api/auth/users",
        json={
            "email": f"test_evento_{role}_{uuid.uuid4().hex[:8]}@lokal.com",
            "password": "event1234567",
            "name": f"TEST_Evento_{role}",
            "role": role,
        },
    )
    assert created_user.status_code == 200, created_user.text
    user = created_user.json()
    CREATED["users"].append(user["id"])
    event_id = None
    try:
        login = requests.post(
            f"{BASE_URL}/api/auth/login",
            json={"email": user["email"], "password": "event1234567"},
        )
        assert login.status_code == 200, login.text
        account = requests.Session()
        account.headers["Authorization"] = f"Bearer {login.json()['access_token']}"
        response = account.post(
            f"{BASE_URL}/api/dashboard/events",
            json={
                "title": f"TEST_Evento_{role}_{uuid.uuid4().hex[:6]}",
                "description": "Evento registrado por perfil não administrador",
                "event_date": "2030-01-02",
            },
        )
        assert response.status_code == 200, response.text
        event_id = response.json()["id"]
        assert response.json()["created_by"] == user["name"]
    finally:
        if event_id:
            admin.delete(f"{BASE_URL}/api/dashboard/events/{event_id}")


def test_day_close_is_saved_and_idempotent(admin):
    product = _prod(admin, "TEST_Fechamento_Estoque", [{"size": "U", "stock": 100}])
    order_response = admin.post(
        f"{BASE_URL}/api/orders",
        json={
            "customer_name": "TEST_Fechamento",
            "items": [{
                "product_id": product["id"],
                "name": product["name"],
                "size": "U",
                "qty": 23,
                "unit_price": 1,
            }],
            "returned_items": [{
                "product_id": product["id"],
                "name": product["name"],
                "size": "U",
                "qty": 5,
                "reason": "TEST_Devolução",
            }],
            "status": "Aprovado",
        },
    )
    assert order_response.status_code == 200, order_response.text
    order = order_response.json()
    CREATED["orders"].append(order["id"])
    fulfilled = admin.post(
        f"{BASE_URL}/api/orders/{order['id']}/fulfill",
        json={"delivery_type": "RETIRADA", "signer_name": "TEST_Responsável pela retirada"},
    )
    assert fulfilled.status_code == 200, fulfilled.text
    assert fulfilled.json()["fulfilled_at"]
    assert fulfilled.json()["signer_name"] == "TEST_Responsável pela retirada"
    order_movements = [
        movement
        for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
        if movement.get("order_id") == order["id"]
    ]
    assert sum(
        float(movement["qty"])
        for movement in order_movements
        if movement["kind"] == "ENTRADA"
    ) == 5
    assert sum(
        float(movement["qty"])
        for movement in order_movements
        if movement["kind"] == "SAIDA"
    ) == 23
    repeated_fulfillment = admin.post(
        f"{BASE_URL}/api/orders/{order['id']}/fulfill",
        json={"delivery_type": "RETIRADA"},
    )
    assert repeated_fulfillment.status_code == 400
    assert len([
        movement
        for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
        if movement.get("order_id") == order["id"]
    ]) == len(order_movements)

    vehicle_response = admin.post(
        f"{BASE_URL}/api/vehicles",
        json={"name": f"TEST_Fechamento_{uuid.uuid4().hex[:6]}", "current_km": 120},
    )
    assert vehicle_response.status_code == 200, vehicle_response.text
    vehicle = vehicle_response.json()
    CREATED["vehicles"].append(vehicle["id"])

    lower_odometer = admin.post(
        f"{BASE_URL}/api/dashboard/close-day",
        json={"vehicle_id": vehicle["id"], "current_km": 119},
    )
    assert lower_odometer.status_code == 400, lower_odometer.text

    backups_before_close = admin.get(f"{BASE_URL}/api/dashboard/backups").json()
    first = admin.post(
        f"{BASE_URL}/api/dashboard/close-day",
        json={"vehicle_id": vehicle["id"], "current_km": 157.5},
    )
    assert first.status_code == 200, first.text
    report = first.json()
    assert {"id", "date", "closed_at", "summary", "orders", "stock_movements", "expenses"} <= report.keys()
    assert {"orders_count", "orders_total", "stock_movements_count", "expenses_count", "expenses_total"} <= report["summary"].keys()
    assert report["summary"]["stock_out_quantity"] >= 23
    assert report["summary"]["stock_return_quantity"] >= 5
    assert "stock_reconciliation" not in report
    assert "global_logout_done" not in report
    assert any(
        movement.get("order_id") == order["id"] and movement["kind"] == "ENTRADA"
        for movement in report["stock_movements"]
    )
    assert any(item["id"] == order["id"] for item in report["orders"])
    mileage_trip = next(
        expense for expense in report["expenses"]
        if expense.get("description") == "Quilometragem fora das entregas"
        and expense.get("vehicle_id") == vehicle["id"]
    )
    assert mileage_trip["km"] == 37.5
    assert mileage_trip["odometer_km"] == 157.5
    updated_vehicle = next(
        item for item in admin.get(f"{BASE_URL}/api/vehicles").json()
        if item["id"] == vehicle["id"]
    )
    assert updated_vehicle["current_km"] == 157.5
    assert "backup_id" not in report
    assert admin.get(f"{BASE_URL}/api/dashboard/backups").json() == backups_before_close
    backup_response = admin.get(f"{BASE_URL}/api/dashboard/backups/export")
    assert backup_response.status_code == 200, backup_response.text
    assert backup_response.content.startswith(b"PK")
    with zipfile.ZipFile(io.BytesIO(backup_response.content)) as backup_archive:
        assert "manifest.json" in backup_archive.namelist()
        assert "data/orders.json" in backup_archive.namelist()
    assert admin.get(f"{BASE_URL}/api/dashboard/backups").json() == backups_before_close

    repeated = admin.post(f"{BASE_URL}/api/dashboard/close-day")
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["id"] == report["id"]
    assert repeated.json()["already_closed"] is True
    history = admin.get(f"{BASE_URL}/api/dashboard/closures")
    assert history.status_code == 200, history.text
    assert any(closure["date"] == report["date"] for closure in history.json())
    saved_report = admin.get(f"{BASE_URL}/api/dashboard/closures/{report['date']}")
    assert saved_report.status_code == 200, saved_report.text
    assert saved_report.json()["id"] == report["id"]
    assert any(item["id"] == order["id"] for item in saved_report.json()["orders"])
    assert admin.get(f"{BASE_URL}/api/auth/me").status_code == 200

    confirmed = admin.post(f"{BASE_URL}/api/dashboard/close-day/confirm")
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["global_logout_done"] is True
    assert admin.get(f"{BASE_URL}/api/auth/me").status_code == 401


def test_auto_endpoint_aliases_vehicle_crud(admin):
    name = f"TEST_Auto_{uuid.uuid4().hex[:6]}"
    created = admin.post(
        f"{BASE_URL}/api/auto",
        json={"name": name, "current_km": 120},
    )
    assert created.status_code == 200, created.text
    vehicle = created.json()
    CREATED["vehicles"].append(vehicle["id"])
    assert any(item["id"] == vehicle["id"] for item in admin.get(f"{BASE_URL}/api/vehicles").json())

    fetched = admin.get(f"{BASE_URL}/api/auto/{vehicle['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["name"] == name

    updated = admin.put(
        f"{BASE_URL}/api/auto/{vehicle['id']}",
        json={"current_km": 135},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["current_km"] == 135
    assert admin.get(f"{BASE_URL}/api/vehicles/{vehicle['id']}").json()["current_km"] == 135

    deleted = admin.delete(f"{BASE_URL}/api/auto/{vehicle['id']}")
    assert deleted.status_code == 200, deleted.text
    assert admin.get(f"{BASE_URL}/api/vehicles/{vehicle['id']}").status_code == 404


def test_vehicle_maintenance_uses_registered_vehicle_details(admin):
    vehicle_response = admin.post(
        f"{BASE_URL}/api/vehicles",
        json={
            "name": f"TEST_Manutencao_{uuid.uuid4().hex[:6]}",
            "model": "Civic",
            "plate": "ABC1D23",
            "current_km": 48250,
        },
    )
    assert vehicle_response.status_code == 200, vehicle_response.text
    vehicle = vehicle_response.json()
    CREATED["vehicles"].append(vehicle["id"])

    maintenance_response = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "MANUTENCAO",
            "description": "Troca de óleo",
            "amount": 250,
            "vehicle_id": vehicle["id"],
            "vehicle_model": "Dados digitados",
            "plate": "ERRADA",
            "km": 1,
        },
    )
    assert maintenance_response.status_code == 200, maintenance_response.text
    maintenance = maintenance_response.json()
    CREATED["expenses"].append(maintenance["id"])
    assert maintenance["vehicle_id"] == vehicle["id"]
    assert maintenance["vehicle_model"] == f"{vehicle['name']} · Civic"
    assert maintenance["plate"] == vehicle["plate"]
    assert maintenance["km"] == vehicle["current_km"]

    updated_vehicle = admin.put(
        f"{BASE_URL}/api/vehicles/{vehicle['id']}",
        json={"current_km": 50000},
    )
    assert updated_vehicle.status_code == 200, updated_vehicle.text

    updated = admin.put(
        f"{BASE_URL}/api/expenses/{maintenance['id']}",
        json={"km": 2, "plate": "TROCADA"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["plate"] == vehicle["plate"]
    assert updated.json()["km"] == vehicle["current_km"]

    invalid_vehicle = admin.post(
        f"{BASE_URL}/api/expenses",
        json={
            "type": "MANUTENCAO",
            "description": "Serviço inválido",
            "amount": 100,
            "vehicle_id": "missing-vehicle",
        },
    )
    assert invalid_vehicle.status_code == 400


def test_reset_orders_preserves_settings_and_customers(admin):
    customer_response = admin.post(
        f"{BASE_URL}/api/customers",
        json={"name": f"TEST_Reset_{uuid.uuid4().hex[:6]}"},
    )
    assert customer_response.status_code == 200, customer_response.text
    customer = customer_response.json()
    CREATED["customers"].append(customer["id"])

    first_order = admin.post(
        f"{BASE_URL}/api/orders",
        json={"customer_name": "TEST_Ordem para zerar", "items": []},
    )
    assert first_order.status_code == 200, first_order.text
    CREATED["orders"].append(first_order.json()["id"])

    old_settings = admin.get(f"{BASE_URL}/api/settings").json()
    result = admin.post(f"{BASE_URL}/api/settings/data-reset", json={"groups": ["orders"]})
    assert result.status_code == 200, result.text
    assert result.json()["order_number_reset"] is True
    assert result.json()["preserved"] == ["users", "settings", "backups"]
    assert admin.get(f"{BASE_URL}/api/orders/number-sequence").json()["current_number"] == 0
    assert any(item["id"] == customer["id"] for item in admin.get(f"{BASE_URL}/api/customers").json())
    assert admin.get(f"{BASE_URL}/api/settings").json()["store_name"] == old_settings["store_name"]

    next_order = admin.post(
        f"{BASE_URL}/api/orders",
        json={"customer_name": "TEST_Primeiro após zerar", "items": []},
    )
    assert next_order.status_code == 200, next_order.text
    CREATED["orders"].append(next_order.json()["id"])
    assert next_order.json()["number"] == 1


# --- Integridade de estoque: edição, histórico, idempotência e devoluções ---
def _movements(admin, **filters):
    return [
        movement
        for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
        if all(movement.get(key) == value for key, value in filters.items())
    ]


def _order(admin, payload):
    response = admin.post(f"{BASE_URL}/api/orders", json=payload)
    assert response.status_code == 200, response.text
    order = response.json()
    CREATED["orders"].append(order["id"])
    return order


class TestStockIntegrity:
    def test_product_edit_preserves_stock_and_validates_grade_and_sku(self, admin):
        product = _prod(admin, "TEST_Integridade_Produto", [{"size": "M", "stock": 5}])
        initial = _movements(admin, product_id=product["id"])
        assert len(initial) == 1
        assert initial[0]["kind"] == "ENTRADA"
        assert initial[0]["reason"] == "Estoque inicial do cadastro do produto"
        assert initial[0]["previous_quantity"] == 0
        assert initial[0]["quantity_after"] == 5
        assert initial[0]["created_by"] == "public-access"
        assert initial[0]["created_by_name"]

        entry = admin.post(
            f"{BASE_URL}/api/stock_movements",
            json={
                "product_id": product["id"],
                "size": "M",
                "qty": 2,
                "kind": "ENTRADA",
                "reason": "TEST_entrada_antes_edicao",
            },
        )
        assert entry.status_code == 200, entry.text
        assert _stock(admin, product["id"], "M") == 7

        # Payload com saldo velho/errado não pode sobrescrever o saldo atual.
        edited = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={
                "name": "TEST_Integridade_Produto_Editado",
                "price": 123,
                "sizes": [{"size": "m", "stock": 999, "stock_min": 2}],
            },
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["price"] == 123
        assert edited.json()["sizes"] == [{"size": "M", "stock": 7, "stock_min": 2}]
        assert _stock(admin, product["id"], "M") == 7

        new_size_with_stock = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "M"}, {"size": "G", "stock": 1}]},
        )
        assert new_size_with_stock.status_code == 400
        new_size = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "M"}, {"size": "G", "stock": 0}]},
        )
        assert new_size.status_code == 200, new_size.text
        assert _stock(admin, product["id"], "G") == 0

        remove_size_with_stock = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "G"}]},
        )
        assert remove_size_with_stock.status_code == 400
        duplicate_size = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "M"}, {"size": "m"}]},
        )
        assert duplicate_size.status_code == 400
        fractional_minimum = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "M", "stock_min": 1.5}, {"size": "G"}]},
        )
        assert fractional_minimum.status_code == 400
        negative_minimum = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sizes": [{"size": "M", "stock_min": -1}, {"size": "G"}]},
        )
        assert negative_minimum.status_code == 400

        duplicate_grade = admin.post(
            f"{BASE_URL}/api/products",
            json={
                "name": "TEST_Grade_Duplicada",
                "sku": f"TEST_DUP_{uuid.uuid4().hex[:6]}",
                "price": 10,
                "sizes": [{"size": "M", "stock": 1}, {"size": "m", "stock": 2}],
            },
        )
        assert duplicate_grade.status_code == 400
        fractional_initial = admin.post(
            f"{BASE_URL}/api/products",
            json={
                "name": "TEST_Estoque_Fracionario",
                "sku": f"TEST_FRAC_{uuid.uuid4().hex[:6]}",
                "price": 10,
                "sizes": [{"size": "M", "stock": 1.5}],
            },
        )
        assert fractional_initial.status_code == 400

        other_sku = f"TEST_SKU_{uuid.uuid4().hex[:6]}"
        other = admin.post(
            f"{BASE_URL}/api/products",
            json={
                "name": "TEST_Outro_SKU",
                "sku": other_sku,
                "price": 10,
                "sizes": [{"size": "M", "stock": 0}],
            },
        )
        assert other.status_code == 200, other.text
        CREATED["products"].append(other.json()["id"])
        duplicate_sku = admin.post(
            f"{BASE_URL}/api/products",
            json={
                "name": "TEST_SKU_Duplicado",
                "sku": other_sku.lower(),
                "price": 10,
                "sizes": [{"size": "M", "stock": 0}],
            },
        )
        assert duplicate_sku.status_code == 409
        steal_sku = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sku": other_sku.lower()},
        )
        assert steal_sku.status_code == 409
        keep_own_sku = admin.put(
            f"{BASE_URL}/api/products/{product['id']}",
            json={"sku": product["sku"].lower()},
        )
        assert keep_own_sku.status_code == 200, keep_own_sku.text

    def test_manual_movement_idempotency_integer_negative_and_reversal(self, admin):
        product = _prod(admin, "TEST_Integridade_Manual", [{"size": "M", "stock": 3}])
        key = f"test-manual-{uuid.uuid4().hex}"
        payload = {
            "product_id": product["id"],
            "size": "M",
            "qty": 2,
            "kind": "ENTRADA",
            "reason": "TEST_manual_idempotente",
            "idempotency_key": key,
        }
        first = admin.post(f"{BASE_URL}/api/stock_movements", json=payload)
        assert first.status_code == 200, first.text
        assert first.json()["previous_quantity"] == 3
        assert first.json()["quantity_after"] == 5
        assert first.json()["created_by"] == "public-access"
        assert first.json()["created_by_name"]
        repeated = admin.post(f"{BASE_URL}/api/stock_movements", json=payload)
        assert repeated.status_code == 200, repeated.text
        assert repeated.json()["id"] == first.json()["id"]
        assert _stock(admin, product["id"], "M") == 5
        assert len(_movements(admin, product_id=product["id"], reason="TEST_manual_idempotente")) == 1

        conflicting = admin.post(
            f"{BASE_URL}/api/stock_movements",
            json={**payload, "qty": 3},
        )
        assert conflicting.status_code == 409
        fractional = admin.post(
            f"{BASE_URL}/api/stock_movements",
            json={
                "product_id": product["id"],
                "size": "M",
                "qty": 1.5,
                "kind": "ENTRADA",
                "reason": "TEST_manual_fracionado",
            },
        )
        assert fractional.status_code == 400
        assert _stock(admin, product["id"], "M") == 5

        exit_key = f"test-manual-exit-{uuid.uuid4().hex}"
        exit_payload = {
            "product_id": product["id"],
            "size": "M",
            "qty": 6,
            "kind": "SAIDA",
            "reason": "TEST_manual_sem_saldo",
            "idempotency_key": exit_key,
        }
        insufficient = admin.post(f"{BASE_URL}/api/stock_movements", json=exit_payload)
        assert insufficient.status_code == 400
        assert _stock(admin, product["id"], "M") == 5
        replenish = admin.post(
            f"{BASE_URL}/api/stock_movements",
            json={
                "product_id": product["id"],
                "size": "M",
                "qty": 2,
                "kind": "ENTRADA",
                "reason": "TEST_manual_reposicao",
            },
        )
        assert replenish.status_code == 200, replenish.text
        retried_exit = admin.post(f"{BASE_URL}/api/stock_movements", json=exit_payload)
        assert retried_exit.status_code == 200, retried_exit.text
        assert retried_exit.json()["previous_quantity"] == 7
        assert retried_exit.json()["quantity_after"] == 1
        assert _stock(admin, product["id"], "M") == 1

        reversal_product = _prod(admin, "TEST_Integridade_Estorno", [{"size": "M", "stock": 4}])
        exit_movement = admin.post(
            f"{BASE_URL}/api/stock_movements",
            json={
                "product_id": reversal_product["id"],
                "size": "M",
                "qty": 1,
                "kind": "SAIDA",
                "reason": "TEST_saida_para_estornar",
            },
        )
        assert exit_movement.status_code == 200, exit_movement.text
        assert _stock(admin, reversal_product["id"], "M") == 3
        reversed_response = admin.delete(
            f"{BASE_URL}/api/stock_movements/{exit_movement.json()['id']}"
        )
        assert reversed_response.status_code == 200, reversed_response.text
        assert _stock(admin, reversal_product["id"], "M") == 4
        movements = _movements(admin, product_id=reversal_product["id"])
        original = next(m for m in movements if m["id"] == exit_movement.json()["id"])
        reversal = next(m for m in movements if m["kind"] == "ESTORNO")
        assert original["reversed_at"]
        assert original["reversed_by"] == "public-access"
        assert original["reversed_by_name"]
        assert reversal["reversal_of"] == original["id"]
        assert reversal["previous_quantity"] == 3
        assert reversal["quantity_after"] == 4
        assert reversal["created_by"] == "public-access"
        assert admin.delete(
            f"{BASE_URL}/api/stock_movements/{original['id']}"
        ).status_code == 409
        assert admin.delete(
            f"{BASE_URL}/api/stock_movements/{reversal['id']}"
        ).status_code == 400
        assert _stock(admin, reversal_product["id"], "M") == 4

    def test_reconcile_idempotency_integer_and_explicit_zero(self, admin):
        product = _prod(admin, "TEST_Integridade_Conferencia", [{"size": "M", "stock": 5}])
        key = f"test-reconcile-{uuid.uuid4().hex}"
        payload = {
            "items": [{"product_id": product["id"], "size": "M", "quantity": 8}],
            "idempotency_key": key,
        }
        first = admin.post(f"{BASE_URL}/api/stock_movements/reconcile", json=payload)
        assert first.status_code == 200, first.text
        assert first.json() == {"updated": 1}
        assert _stock(admin, product["id"], "M") == 8
        repeated = admin.post(f"{BASE_URL}/api/stock_movements/reconcile", json=payload)
        assert repeated.status_code == 200, repeated.text
        assert repeated.json() == {"updated": 1}
        assert _stock(admin, product["id"], "M") == 8
        adjustments = _movements(
            admin,
            product_id=product["id"],
            reason="Ajuste por conferência de estoque",
        )
        assert len(adjustments) == 1
        assert adjustments[0]["previous_quantity"] == 5
        assert adjustments[0]["quantity_after"] == 8
        assert adjustments[0]["created_by"] == "public-access"

        conflicting = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile",
            json={
                "items": [{"product_id": product["id"], "size": "M", "quantity": 9}],
                "idempotency_key": key,
            },
        )
        assert conflicting.status_code == 409
        fractional = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile",
            json={
                "items": [{"product_id": product["id"], "size": "M", "quantity": 8.5}],
                "idempotency_key": f"test-reconcile-frac-{uuid.uuid4().hex}",
            },
        )
        assert fractional.status_code == 400
        assert _stock(admin, product["id"], "M") == 8

        zero_key = f"test-reconcile-zero-{uuid.uuid4().hex}"
        zero_payload = {
            "items": [{"product_id": product["id"], "size": "M", "quantity": 0}],
            "idempotency_key": zero_key,
        }
        zero = admin.post(f"{BASE_URL}/api/stock_movements/reconcile", json=zero_payload)
        assert zero.status_code == 200, zero.text
        assert zero.json() == {"updated": 1}
        assert _stock(admin, product["id"], "M") == 0
        repeated_zero = admin.post(
            f"{BASE_URL}/api/stock_movements/reconcile", json=zero_payload
        )
        assert repeated_zero.status_code == 200, repeated_zero.text
        assert repeated_zero.json() == {"updated": 1}
        assert _stock(admin, product["id"], "M") == 0

    def test_montar_desmontar_idempotency_and_integer_quantity(self, admin):
        trouser = _prod(admin, "TEST_Integridade_Calca", [{"size": "M", "stock": 3}])
        jacket = _prod(admin, "TEST_Integridade_Gandola", [{"size": "M", "stock": 3}])
        uniform = _prod(
            admin,
            "TEST_Integridade_Farda",
            [{"size": "M", "stock": 1}],
            linked_ids=[trouser["id"], jacket["id"]],
        )

        disassembly_key = f"test-desmontar-{uuid.uuid4().hex}"
        disassembly_payload = {"size": "M", "qty": 1, "idempotency_key": disassembly_key}
        first = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/desmontar",
            json=disassembly_payload,
        )
        assert first.status_code == 200, first.text
        assert _stock(admin, uniform["id"], "M") == 0
        assert _stock(admin, trouser["id"], "M") == 4
        assert _stock(admin, jacket["id"], "M") == 4
        repeated = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/desmontar",
            json=disassembly_payload,
        )
        assert repeated.status_code == 200, repeated.text
        assert _stock(admin, uniform["id"], "M") == 0
        assert _stock(admin, trouser["id"], "M") == 4
        conflicting = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/desmontar",
            json={"size": "M", "qty": 2, "idempotency_key": disassembly_key},
        )
        assert conflicting.status_code == 409
        fractional = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/desmontar",
            json={"size": "M", "qty": 1.5},
        )
        assert fractional.status_code == 400

        assembly_key = f"test-montar-{uuid.uuid4().hex}"
        assembly_payload = {"size": "M", "qty": 2, "idempotency_key": assembly_key}
        assembled = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json=assembly_payload,
        )
        assert assembled.status_code == 200, assembled.text
        assert _stock(admin, uniform["id"], "M") == 2
        assert _stock(admin, trouser["id"], "M") == 2
        assert _stock(admin, jacket["id"], "M") == 2
        repeated_assembly = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json=assembly_payload,
        )
        assert repeated_assembly.status_code == 200, repeated_assembly.text
        assert _stock(admin, uniform["id"], "M") == 2
        assert _stock(admin, trouser["id"], "M") == 2
        conflicting_assembly = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json={"size": "M", "qty": 1, "idempotency_key": assembly_key},
        )
        assert conflicting_assembly.status_code == 409
        fractional_assembly = admin.post(
            f"{BASE_URL}/api/products/{uniform['id']}/montar",
            json={"size": "M", "qty": 1.5},
        )
        assert fractional_assembly.status_code == 422
        montage_movements = [
            movement
            for movement in _movements(admin, product_id=uniform["id"])
            if movement["kind"] in {"MONTAGEM_ENTRADA", "MONTAGEM_SAIDA"}
        ]
        assert montage_movements
        assert all(movement["created_by"] == "public-access" for movement in montage_movements)
        assert all(movement["previous_quantity"] is not None for movement in montage_movements)
        assert all(movement["quantity_after"] is not None for movement in montage_movements)

    def test_return_cap_linked_avulsa_edit_and_cancel_releases(self, admin):
        product = _prod(
            admin,
            "TEST_Integridade_Devolucao",
            [{"size": "G", "stock": 10}, {"size": "M", "stock": 10}],
        )

        def returned_item(size, qty):
            return {
                "product_id": product["id"],
                "name": product["name"],
                "size": size,
                "qty": qty,
            }

        sale = _order(admin, {
            "customer_name": "TEST_Integridade_Devolucao",
            "status": "Separado",
            "items": [{**returned_item("G", 2), "unit_price": 50}],
        })
        assert _stock(admin, product["id"], "G") == 8

        too_much = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 3)],
        })
        assert too_much.status_code == 422
        wrong_size = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("M", 1)],
        })
        assert wrong_size.status_code == 422
        missing_original = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": "missing-original-order",
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert missing_original.status_code == 422
        unlinked = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert unlinked.status_code == 422

        first_return = _order(admin, {
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert _stock(admin, product["id"], "G") == 9
        non_sale_original = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": first_return["id"],
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert non_sale_original.status_code == 422
        accumulated_too_much = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 2)],
        })
        assert accumulated_too_much.status_code == 422
        second_return = _order(admin, {
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert _stock(admin, product["id"], "G") == 10

        edit_too_much = admin.put(
            f"{BASE_URL}/api/orders/{second_return['id']}",
            json={"returned_items": [returned_item("G", 2)]},
        )
        assert edit_too_much.status_code == 422
        edit_same = admin.put(
            f"{BASE_URL}/api/orders/{second_return['id']}",
            json={"returned_items": [returned_item("G", 1)]},
        )
        assert edit_same.status_code == 200, edit_same.text
        assert _stock(admin, product["id"], "G") == 10

        fractional = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "avulsa": True,
            "items": [],
            "returned_items": [returned_item("M", 1.5)],
        })
        assert fractional.status_code == 422
        avulsa = _order(admin, {
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "avulsa": True,
            "items": [],
            "returned_items": [returned_item("M", 1)],
        })
        assert avulsa["avulsa"] is True
        assert _stock(admin, product["id"], "M") == 11

        cancelled = admin.put(
            f"{BASE_URL}/api/orders/{first_return['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled.status_code == 200, cancelled.text
        assert _stock(admin, product["id"], "G") == 9
        replacement_return = _order(admin, {
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao",
            "original_order_id": sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert replacement_return["original_order_id"] == sale["id"]
        assert _stock(admin, product["id"], "G") == 10

        own_too_much = admin.post(f"{BASE_URL}/api/orders", json={
            "customer_name": "TEST_Integridade_Devolucao_Propria",
            "status": "Separado",
            "items": [{**returned_item("G", 1), "unit_price": 50}],
            "returned_items": [returned_item("G", 2)],
        })
        assert own_too_much.status_code == 422
        own_return_sale = _order(admin, {
            "customer_name": "TEST_Integridade_Devolucao_Propria",
            "status": "Separado",
            "items": [{**returned_item("G", 1), "unit_price": 50}],
            "returned_items": [returned_item("G", 1)],
        })
        assert _stock(admin, product["id"], "G") == 10
        linked_after_own = admin.post(f"{BASE_URL}/api/orders", json={
            "type": "DEVOLUCAO",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Devolucao_Propria",
            "original_order_id": own_return_sale["id"],
            "items": [],
            "returned_items": [returned_item("G", 1)],
        })
        assert linked_after_own.status_code == 422

    def test_cancel_exchange_reverses_replacement_and_returned_entry(self, admin):
        product = _prod(
            admin,
            "TEST_Integridade_Troca",
            [{"size": "G", "stock": 5}, {"size": "M", "stock": 5}],
        )
        sale = _order(admin, {
            "customer_name": "TEST_Integridade_Troca",
            "status": "Separado",
            "items": [{
                "product_id": product["id"],
                "name": product["name"],
                "size": "G",
                "qty": 1,
                "unit_price": 50,
            }],
        })
        assert _stock(admin, product["id"], "G") == 4
        exchange = _order(admin, {
            "type": "TROCA",
            "status": "Separado",
            "customer_name": "TEST_Integridade_Troca",
            "original_order_id": sale["id"],
            "items": [{
                "product_id": product["id"],
                "name": product["name"],
                "size": "M",
                "qty": 1,
                "unit_price": 50,
            }],
            "returned_items": [{
                "product_id": product["id"],
                "name": product["name"],
                "size": "G",
                "qty": 1,
            }],
        })
        assert _stock(admin, product["id"], "G") == 5
        assert _stock(admin, product["id"], "M") == 4
        cancelled = admin.put(
            f"{BASE_URL}/api/orders/{exchange['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled.status_code == 200, cancelled.text
        assert _stock(admin, product["id"], "G") == 4
        assert _stock(admin, product["id"], "M") == 5
        movements = _movements(admin, order_id=exchange["id"])
        assert sorted(movement["kind"] for movement in movements) == [
            "ENTRADA", "ESTORNO", "ESTORNO", "SAIDA",
        ]
        assert all(
            movement.get("reversed_at")
            for movement in movements
            if movement["kind"] != "ESTORNO"
        )

    def test_preserve_stock_delete_cancel_and_item_edit_reverse_history(self, admin):
        delete_product = _prod(admin, "TEST_Preserve_Excluir", [{"size": "M", "stock": 5}])
        delete_order = _order(admin, {
            "customer_name": "TEST_Preserve_Excluir",
            "status": "Separado",
            "items": [{
                "product_id": delete_product["id"],
                "name": delete_product["name"],
                "size": "M",
                "qty": 2,
                "unit_price": 10,
            }],
        })
        assert _stock(admin, delete_product["id"], "M") == 3
        preserved = admin.put(
            f"{BASE_URL}/api/orders/{delete_order['id']}",
            json={"status": "Anotado", "preserve_stock": True},
        )
        assert preserved.status_code == 200, preserved.text
        assert _stock(admin, delete_product["id"], "M") == 3
        deleted = admin.delete(f"{BASE_URL}/api/orders/{delete_order['id']}")
        assert deleted.status_code == 200, deleted.text
        assert _stock(admin, delete_product["id"], "M") == 5
        assert admin.get(f"{BASE_URL}/api/orders/{delete_order['id']}").status_code == 404
        delete_movements = _movements(admin, order_id=delete_order["id"])
        assert sorted(movement["kind"] for movement in delete_movements) == ["ESTORNO", "SAIDA"]
        assert next(m for m in delete_movements if m["kind"] == "SAIDA")["reversed_at"]

        cancel_product = _prod(admin, "TEST_Preserve_Cancelar", [{"size": "M", "stock": 5}])
        cancel_order = _order(admin, {
            "customer_name": "TEST_Preserve_Cancelar",
            "status": "Separado",
            "items": [{
                "product_id": cancel_product["id"],
                "name": cancel_product["name"],
                "size": "M",
                "qty": 2,
                "unit_price": 10,
            }],
            "returned_items": [{
                "product_id": cancel_product["id"],
                "name": cancel_product["name"],
                "size": "M",
                "qty": 1,
            }],
        })
        assert _stock(admin, cancel_product["id"], "M") == 4
        preserved_cancel = admin.put(
            f"{BASE_URL}/api/orders/{cancel_order['id']}",
            json={"status": "Anotado", "preserve_stock": True},
        )
        assert preserved_cancel.status_code == 200, preserved_cancel.text
        cancelled = admin.put(
            f"{BASE_URL}/api/orders/{cancel_order['id']}",
            json={"status": "Cancelado"},
        )
        assert cancelled.status_code == 200, cancelled.text
        assert _stock(admin, cancel_product["id"], "M") == 5
        cancel_movements = _movements(admin, order_id=cancel_order["id"])
        assert sorted(movement["kind"] for movement in cancel_movements) == [
            "ENTRADA", "ESTORNO", "ESTORNO", "SAIDA",
        ]

        edit_product = _prod(admin, "TEST_Preserve_Editar", [{"size": "M", "stock": 5}])
        edit_order = _order(admin, {
            "customer_name": "TEST_Preserve_Editar",
            "status": "Separado",
            "items": [{
                "product_id": edit_product["id"],
                "name": edit_product["name"],
                "size": "M",
                "qty": 2,
                "unit_price": 10,
            }],
        })
        assert _stock(admin, edit_product["id"], "M") == 3
        preserved_edit = admin.put(
            f"{BASE_URL}/api/orders/{edit_order['id']}",
            json={"status": "Anotado", "preserve_stock": True},
        )
        assert preserved_edit.status_code == 200, preserved_edit.text
        edited_items = admin.put(
            f"{BASE_URL}/api/orders/{edit_order['id']}",
            json={"items": [{
                "product_id": edit_product["id"],
                "name": edit_product["name"],
                "size": "M",
                "qty": 1,
                "unit_price": 10,
            }]},
        )
        assert edited_items.status_code == 200, edited_items.text
        assert _stock(admin, edit_product["id"], "M") == 5
        reseparated = admin.put(
            f"{BASE_URL}/api/orders/{edit_order['id']}",
            json={"status": "Separado"},
        )
        assert reseparated.status_code == 200, reseparated.text
        assert _stock(admin, edit_product["id"], "M") == 4
        edit_movements = _movements(admin, order_id=edit_order["id"])
        active_exits = [
            movement for movement in edit_movements
            if movement["kind"] == "SAIDA" and not movement.get("reversed_at")
        ]
        assert len(active_exits) == 1
        assert active_exits[0]["qty"] == 1
        assert any(movement["kind"] == "ESTORNO" for movement in edit_movements)

    def test_legacy_movement_without_trace_fields_remains_readable(self, admin):
        product = _prod(admin, "TEST_Integridade_Legado", [{"size": "M", "stock": 1}])
        movement_id = str(uuid.uuid4())
        with MongoClient(os.environ["MONGO_URL"]) as client:
            database = client[os.environ["DB_NAME"]]
            database.stock_movements.insert_one({
                "id": movement_id,
                "product_id": product["id"],
                "product_name": product["name"],
                "sku": product["sku"],
                "size": "M",
                "qty": 1,
                "kind": "ENTRADA",
                "reason": "TEST_movimento_legado",
                "created_at": "2026-01-01T00:00:00+00:00",
            })
            try:
                legacy = next(
                    movement
                    for movement in admin.get(f"{BASE_URL}/api/stock_movements").json()
                    if movement["id"] == movement_id
                )
                assert legacy["reason"] == "TEST_movimento_legado"
                assert "created_by" not in legacy
                assert "previous_quantity" not in legacy
                assert "quantity_after" not in legacy
            finally:
                database.stock_movements.delete_one({"id": movement_id})
