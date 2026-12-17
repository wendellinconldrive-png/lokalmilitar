import asyncio
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

os.environ.setdefault("MONGO_URL", "mongodb://127.0.0.1:27017")
os.environ.setdefault("DB_NAME", "lokalmilitar_test")
os.environ.setdefault("JWT_SECRET", "test-only-secret")
os.environ.pop("ENABLE_API_DOCS", None)
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import server  # noqa: E402
from server import (  # noqa: E402
    HTTPException,
    allowed_cors_origins,
    app,
    check_auth_rate_limit,
    clear_auth_failures,
    create_token,
    get_current_user,
    record_auth_failure,
    update_settings,
    validate_new_password,
)


def fake_request(method="POST", path="/api/auth/login"):
    return SimpleNamespace(
        headers={},
        client=SimpleNamespace(host="203.0.113.10"),
        method=method,
        url=SimpleNamespace(path=path),
    )


class FakeCollection:
    def __init__(self, document=None):
        self.document = document
        self.inserted = []
        self.updated = []

    async def find_one(self, query, projection=None):
        if self.document is None:
            return None
        return dict(self.document)

    async def insert_one(self, document):
        self.inserted.append(document)
        return SimpleNamespace(inserted_id=document.get("id"))

    async def update_one(self, query, update, upsert=False):
        self.updated.append((query, update, upsert))
        if self.document is None:
            self.document = {"_id": query.get("_id"), "id": query.get("id")}
        self.document.update(update.get("$set", {}))
        return SimpleNamespace(matched_count=1, modified_count=1)

    async def delete_one(self, query):
        self.document = None
        return SimpleNamespace(deleted_count=1)


class FakeRateLimitCollection:
    def __init__(self):
        self.documents = {}

    async def find_one(self, query, projection=None):
        document = self.documents.get(query.get("_id"))
        return dict(document) if document else None

    async def update_one(self, query, update, upsert=False):
        document = self.documents.setdefault(query["_id"], {"_id": query["_id"]})
        document.update(update.get("$set", {}))
        return SimpleNamespace(matched_count=1, modified_count=1)

    async def delete_one(self, query):
        self.documents.pop(query.get("_id"), None)
        return SimpleNamespace(deleted_count=1)


def test_api_docs_disabled_by_default():
    assert app.docs_url is None
    assert app.redoc_url is None
    assert app.openapi_url is None


def test_cors_defaults_to_official_origin(monkeypatch):
    monkeypatch.delenv("CORS_ORIGINS", raising=False)
    monkeypatch.delenv("ALLOW_WILDCARD_CORS", raising=False)
    assert allowed_cors_origins() == ["https://lokalmilitar.vercel.app"]

    monkeypatch.setenv("CORS_ORIGINS", "*")
    assert allowed_cors_origins() == ["https://lokalmilitar.vercel.app"]

    monkeypatch.setenv(
        "CORS_ORIGINS",
        " https://lokalmilitar.vercel.app/ , http://localhost:3000 ",
    )
    assert allowed_cors_origins() == [
        "https://lokalmilitar.vercel.app",
        "http://localhost:3000",
    ]


def test_password_minimum_length():
    with pytest.raises(HTTPException) as error:
        validate_new_password("curta123")
    assert error.value.status_code == 400
    validate_new_password("senha-com-12")


def test_login_rate_limit_locks_after_five_failures(monkeypatch):
    collection = FakeRateLimitCollection()
    audit = FakeCollection()
    monkeypatch.setattr(
        server,
        "db",
        SimpleNamespace(auth_rate_limits=collection, audit_logs=audit),
    )
    request = fake_request()

    async def run():
        for _ in range(5):
            await record_auth_failure("login", "user@example.com", request)
        with pytest.raises(HTTPException) as error:
            await check_auth_rate_limit("login", "user@example.com", request)
        assert error.value.status_code == 429
        await clear_auth_failures("login", "user@example.com", request)
        await check_auth_rate_limit("login", "user@example.com", request)

    asyncio.run(run())
    assert audit.inserted[0]["action"] == "auth.rate_limited"


def test_non_admin_cannot_change_store_settings(monkeypatch):
    settings = FakeCollection({"id": "singleton", "pix_key": "old"})
    audit = FakeCollection()
    monkeypatch.setattr(server, "db", SimpleNamespace(settings=settings, audit_logs=audit))
    seller = {"id": "seller-1", "email": "seller@example.com", "role": "vendedor"}
    request = fake_request(method="PUT", path="/api/settings")

    with pytest.raises(HTTPException) as error:
        asyncio.run(update_settings({"pix_key": "new"}, request, seller))
    assert error.value.status_code == 403

    result = asyncio.run(
        update_settings(
            {"background_color": "#FFFFFF", "unexpected": "ignored"},
            request,
            seller,
        )
    )
    assert result["background_color"] == "#FFFFFF"
    assert "unexpected" not in settings.document
    assert audit.inserted[0]["action"] == "settings.update"
    assert audit.inserted[0]["details"] == {"changed_fields": ["background_color"]}


def test_password_change_token_version_revokes_old_session(monkeypatch):
    users = FakeCollection(
        {
            "id": "user-1",
            "email": "user@example.com",
            "name": "User",
            "role": "vendedor",
            "token_version": 2,
        }
    )
    auth_state = FakeCollection(None)
    monkeypatch.setattr(server, "db", SimpleNamespace(users=users, auth_state=auth_state))
    monkeypatch.delenv("PUBLIC_ACCESS_MODE", raising=False)
    old_token = create_token("user-1", "user@example.com", "vendedor", token_version=1)
    credentials = SimpleNamespace(credentials=old_token)
    request = fake_request(method="GET", path="/api/auth/me")

    with pytest.raises(HTTPException) as error:
        asyncio.run(get_current_user(request, credentials))
    assert error.value.status_code == 401


def test_update_user_without_changes_keeps_sessions(monkeypatch):
    # A tela de Configurações sempre envia e-mail e perfil ao salvar;
    # salvar sem mudar nada não pode derrubar a sessão do usuário.
    class UsersCollection(FakeCollection):
        async def find_one(self, query, projection=None):
            # A consulta de e-mail duplicado exclui o próprio usuário.
            if isinstance(query.get("id"), dict) and query["id"].get("$ne") == "user-1":
                return None
            return await super().find_one(query, projection)

    users = UsersCollection(
        {
            "id": "user-1",
            "email": "user@example.com",
            "name": "User",
            "role": "vendedor",
            "vendor_id": None,
            "token_version": 3,
        }
    )
    audit = FakeCollection()
    monkeypatch.setattr(
        server, "db", SimpleNamespace(users=users, vendors=FakeCollection(), audit_logs=audit)
    )
    admin = {"id": "admin-1", "email": "admin@example.com", "role": "admin"}
    request = fake_request(method="PUT", path="/api/auth/users/user-1")

    asyncio.run(
        server.update_user(
            "user-1",
            {"email": "user@example.com", "role": "vendedor", "vendor_id": None},
            request,
            admin,
        )
    )
    assert "$inc" not in users.updated[-1][1]

    asyncio.run(
        server.update_user(
            "user-1",
            {"email": "user@example.com", "role": "visualizador", "vendor_id": None},
            request,
            admin,
        )
    )
    assert users.updated[-1][1]["$inc"] == {"token_version": 1}


def test_settings_rejects_invalid_types(monkeypatch):
    settings = FakeCollection({"id": "singleton"})
    audit = FakeCollection()
    monkeypatch.setattr(server, "db", SimpleNamespace(settings=settings, audit_logs=audit))
    admin = {"id": "admin-1", "email": "admin@example.com", "role": "admin"}
    request = fake_request(method="PUT", path="/api/settings")

    for payload in (
        {"theme": "texto"},
        {"background_color": "vermelho"},
        {"store_full_name": {"nome": "x"}},
        {"dashboard_preferences": [1, 2]},
    ):
        with pytest.raises(HTTPException) as error:
            asyncio.run(update_settings(payload, request, admin))
        assert error.value.status_code == 400

    result = asyncio.run(
        update_settings({"background_color": "#F5F0E6", "theme": {"font_head": "Oswald"}}, request, admin)
    )
    assert result["background_color"] == "#F5F0E6"


def test_settings_theme_single_source_of_truth(monkeypatch):
    settings = FakeCollection({"id": "singleton"})
    audit = FakeCollection()
    monkeypatch.setattr(server, "db", SimpleNamespace(settings=settings, audit_logs=audit))
    admin = {"id": "admin-1", "email": "admin@example.com", "role": "admin"}
    request = fake_request(method="PUT", path="/api/settings")

    for payload in (
        {"theme": {"primary_color": "verde"}},
        {"theme": {"font_head": "Comic Sans"}},
        {"theme": {"card_header_metallic": "sim"}},
        {"dashboard_preferences": {"colors": {"card_text": "azul"}}},
    ):
        with pytest.raises(HTTPException) as error:
            asyncio.run(update_settings(payload, request, admin))
        assert error.value.status_code == 400

    result = asyncio.run(
        update_settings(
            {
                "background_color": "#e6f0ff",
                "panel_color": "#ede4d0",
                "theme": {"primary_color": "#123456", "chip_color": "#abcdef", "unknown_color": "#000000"},
                "dashboard_preferences": {
                    "card_text_customized": True,
                    "colors": {"card_text": "#123456", "background": "#000000", "chart_line": "#111111"},
                },
            },
            request,
            admin,
        )
    )
    assert result["background_color"] == "#E6F0FF"
    assert result["panel_color"] == "#EDE4D0"
    assert result["theme"] == {"primary_color": "#123456", "chip_color": "#ABCDEF"}
    assert result["dashboard_preferences"]["colors"] == {"card_text": "#123456"}


def test_dashboard_preferences_selection_and_order_are_validated(monkeypatch):
    settings = FakeCollection({
        "id": "singleton",
        "dashboard_preferences": {
            "visibility": {"pending": False},
            "order": ["pending", "orders_today"],
            "card_text_customized": True,
            "colors": {"card_text": "#123456"},
        },
    })
    audit = FakeCollection()
    monkeypatch.setattr(server, "db", SimpleNamespace(settings=settings, audit_logs=audit))
    admin = {"id": "admin-1", "email": "admin@example.com", "role": "admin"}
    request = fake_request(method="PUT", path="/api/settings")

    for preferences in (
        {"order": "pending"},
        {"order": ["pending", 3]},
        {"visibility": {"pending": "nao"}},
        {"grid_positions": {"pending": {"row": 1, "column": 5}}},
        {"grid_positions": {"pending": {"row": True, "column": 1}}},
        {"chart_days": 8},
        {"show_announcements": "sim"},
    ):
        with pytest.raises(HTTPException) as error:
            asyncio.run(update_settings({"dashboard_preferences": preferences}, request, admin))
        assert error.value.status_code == 400

    # Ordem duplicada é normalizada e preferência parcial não apaga o
    # resto da seleção/cor própria já salvas.
    result = asyncio.run(
        update_settings(
            {"dashboard_preferences": {"order": ["orders_today", "pending", "orders_today"]}},
            request,
            admin,
        )
    )
    assert result["dashboard_preferences"]["order"] == ["orders_today", "pending"]
    assert result["dashboard_preferences"]["visibility"] == {"pending": False}
    assert result["dashboard_preferences"]["colors"] == {"card_text": "#123456"}


def test_visualizador_cannot_change_global_appearance_or_dashboard(monkeypatch):
    settings = FakeCollection({"id": "singleton"})
    audit = FakeCollection()
    monkeypatch.setattr(server, "db", SimpleNamespace(settings=settings, audit_logs=audit))
    viewer = {"id": "viewer-1", "email": "viewer@example.com", "role": "visualizador"}
    request = fake_request(method="PUT", path="/api/settings")

    with pytest.raises(HTTPException) as error:
        asyncio.run(
            update_settings(
                {"dashboard_preferences": {"order": ["pending"]}},
                request,
                viewer,
            )
        )
    assert error.value.status_code == 403
