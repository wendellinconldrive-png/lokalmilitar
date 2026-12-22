from dotenv import load_dotenv
from pathlib import Path
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

import os
import re
import json
import uuid
import secrets
import hashlib
import asyncio
import jwt
import bcrypt
import logging
import math
import io
import tempfile
import zipfile
import zlib
import time
import threading
from functools import lru_cache
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Any
from requests.exceptions import RequestException
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo
import requests
from fastapi import (
    APIRouter,
    Body,
    Depends,
    FastAPI,
    File,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import JSONResponse, RedirectResponse, StreamingResponse
from starlette.background import BackgroundTask
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorGridFSBucket
from pydantic import BaseModel, Field, ConfigDict, EmailStr
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError, PyMongoError
from bson import ObjectId, json_util
from gridfs.errors import NoFile
from pywebpush import WebPushException, webpush
from push_notifications import (
    NOTIFICATION_TYPES,
    build_scheduled_notifications,
    normalize_preferences,
    order_fulfilled_notification,
    preference_allows,
    stock_entry_notification,
)
from catalog_extras import (
    normalize_customer_product_prices,
    normalize_measurements,
)
from custom_notices import (
    custom_notice_notification,
    due_occurrence,
    normalize_custom_notice,
)
from google_calendar import (
    build_calendar_events,
    build_due_notifications,
    decrypt_token,
    encrypt_token,
    exchange_code,
    google_account_email,
    google_configuration_missing,
    oauth_authorization_url,
    push_configuration_missing,
    sync_calendar,
)

FUEL_TYPES = ("Gasolina", "Etanol", "Diesel", "GNV")
DEFAULT_FUEL_PRICES = {fuel_type: 0 for fuel_type in FUEL_TYPES}
DEFAULT_DEPOT_ADDRESS = "RUA SALUSTIANO SILVA 550, LOJA H, CEP 21745590"
LEGACY_DEFAULT_DEPOT_ADDRESS = "Rua Salustiano Silva, Nº 550, H - 21745590 - Rio de Janeiro, RJ"
RESET_GROUPS = {
    "orders": "Pedidos, comissões e registros vinculados",
    "inventory": "Produtos, categorias, grades e movimentações de estoque",
    "customers": "Clientes",
    "suppliers": "Fornecedores",
    "vehicles": "Veículos",
    "expenses": "Despesas, insumos, viagens e manutenções",
    "vendors": "Vendedores",
    "day_closures": "Relatórios de fechamento do dia",
    "dashboard_events": "Anotações do painel e pendências arquivadas",
}
BUSINESS_TIMEZONE = ZoneInfo("America/Sao_Paulo")
OFFICIAL_FRONTEND_ORIGIN = "https://lokalmilitar.vercel.app"
MIN_PASSWORD_LENGTH = 12
AUTH_RATE_LIMIT_MAX_FAILURES = 5
AUTH_RATE_LIMIT_WINDOW = timedelta(minutes=15)
AUTH_RATE_LIMIT_LOCK = timedelta(minutes=15)


def _env_bool(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def allowed_cors_origins() -> list[str]:
    origins = [
        origin.strip().rstrip("/")
        for origin in os.environ.get("CORS_ORIGINS", "").split(",")
        if origin.strip()
    ]
    if "*" in origins and _env_bool("ALLOW_WILDCARD_CORS"):
        return ["*"]
    origins = [origin for origin in origins if origin != "*"]
    return origins or [OFFICIAL_FRONTEND_ORIGIN]


def validate_new_password(password: str) -> None:
    if len(password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(400, "A senha deve ter pelo menos 12 caracteres")
    if len(password.encode("utf-8")) > 72:
        raise HTTPException(400, "A senha deve ter no máximo 72 bytes")

def money(value: Any) -> float:
    return round(float(value or 0), 2)

# ---------- DB ----------
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

JWT_SECRET = os.environ["JWT_SECRET"]
JWT_ALG = "HS256"

_api_docs_enabled = _env_bool("ENABLE_API_DOCS")
app = FastAPI(
    title="LOKAL MILITAR API",
    docs_url="/docs" if _api_docs_enabled else None,
    redoc_url="/redoc" if _api_docs_enabled else None,
    openapi_url="/openapi.json" if _api_docs_enabled else None,
)
app.add_middleware(GZipMiddleware, minimum_size=500)
api = APIRouter(prefix="/api")
security = HTTPBearer(auto_error=False)
_google_calendar_sync_lock = asyncio.Lock()
_calendar_worker_task = None

@app.middleware("http")
async def security_headers_and_legacy_writes(request: Request, call_next):
    if request.headers.get("X-Offline-Operation-Id"):
        response = JSONResponse(
            status_code=410,
            content={"detail": "A sincronização offline foi desativada. Atualize o aplicativo."},
        )
    else:
        response = await call_next(request)
    response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    return response


def public_access_enabled() -> bool:
    return os.environ.get("PUBLIC_ACCESS_MODE", "").strip().lower() == "true"

# ---------- Helpers ----------
def new_id() -> str:
    return str(uuid.uuid4())

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _client_ip(request: Optional[Request]) -> str:
    if request is None:
        return ""
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else ""


async def audit_log(
    action: str,
    user: Optional[dict] = None,
    request: Optional[Request] = None,
    details: Optional[dict] = None,
) -> None:
    """Record a security-relevant action without storing secrets or payloads."""
    try:
        now = datetime.now(timezone.utc)
        await db.audit_logs.insert_one({
            "id": new_id(),
            "action": action,
            "user_id": (user or {}).get("id"),
            "user_email": (user or {}).get("email"),
            "role": (user or {}).get("role"),
            "ip": _client_ip(request),
            "method": request.method if request else None,
            "path": request.url.path if request else None,
            "details": details or {},
            "created_at": now,
            "expires_at": now + timedelta(days=180),
        })
    except Exception:
        logging.exception("Failed to write audit log for %s", action)


def _auth_rate_limit_key(action: str, identifier: str, request: Request) -> str:
    raw = f"{action}:{identifier.strip().lower()}:{_client_ip(request)}"
    return hashlib.sha256(raw.encode()).hexdigest()


async def _check_auth_rate_limit_key(key: str) -> None:
    doc = await db.auth_rate_limits.find_one({"_id": key})
    if not doc:
        return
    locked_until = doc.get("locked_until")
    if isinstance(locked_until, datetime):
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        if locked_until > now:
            retry_after = max(1, int((locked_until - now).total_seconds()))
            raise HTTPException(
                429,
                "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
                headers={"Retry-After": str(retry_after)},
            )


async def check_auth_rate_limit(action: str, identifier: str, request: Request) -> None:
    await _check_auth_rate_limit_key(_auth_rate_limit_key(action, identifier, request))
    await _check_auth_rate_limit_key(_auth_rate_limit_key(action, "__ip__", request))


async def _record_auth_failure_key(
    action: str,
    key: str,
    max_failures: int,
) -> bool:
    now = datetime.now(timezone.utc)
    doc = await db.auth_rate_limits.find_one({"_id": key})
    window_started = doc.get("window_started_at") if doc else None
    if isinstance(window_started, datetime) and window_started.tzinfo is None:
        window_started = window_started.replace(tzinfo=timezone.utc)
    if not doc or not isinstance(window_started, datetime) or now - window_started >= AUTH_RATE_LIMIT_WINDOW:
        failures = 1
        window_started = now
    else:
        failures = int(doc.get("failures", 0)) + 1
    locked_until = now + AUTH_RATE_LIMIT_LOCK if failures >= max_failures else None
    await db.auth_rate_limits.update_one(
        {"_id": key},
        {"$set": {
            "action": action,
            "failures": failures,
            "window_started_at": window_started,
            "locked_until": locked_until,
            "updated_at": now,
            "expires_at": now + timedelta(days=1),
        }},
        upsert=True,
    )
    return locked_until is not None


async def record_auth_failure(action: str, identifier: str, request: Request) -> None:
    locked = await _record_auth_failure_key(
        action,
        _auth_rate_limit_key(action, identifier, request),
        AUTH_RATE_LIMIT_MAX_FAILURES,
    )
    ip_locked = await _record_auth_failure_key(
        action,
        _auth_rate_limit_key(action, "__ip__", request),
        AUTH_RATE_LIMIT_MAX_FAILURES * 4,
    )
    if locked or ip_locked:
        await audit_log("auth.rate_limited", request=request, details={"action": action})


async def clear_auth_failures(action: str, identifier: str, request: Request) -> None:
    await db.auth_rate_limits.delete_one({"_id": _auth_rate_limit_key(action, identifier, request)})

def hash_pw(p: str) -> str:
    return bcrypt.hashpw(p.encode(), bcrypt.gensalt()).decode()

def verify_pw(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), password_hash.encode())
    except ValueError:
        return False

def create_token(
    user_id: str,
    email: str,
    role: str,
    auth_epoch: Optional[str] = None,
    token_version: int = 0,
) -> str:
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "tv": int(token_version or 0),
        "exp": datetime.now(timezone.utc) + timedelta(days=7),
    }
    if auth_epoch:
        payload["auth_epoch"] = auth_epoch
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALG)

async def get_current_user(
    request: Request,
    creds: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> dict:
    if not creds:
        if public_access_enabled():
            return {
                "id": "public-access",
                "email": "",
                "name": "Acesso público",
                "role": "admin",
            }
        raise HTTPException(401, "Not authenticated")
    try:
        payload = jwt.decode(creds.credentials, JWT_SECRET, algorithms=[JWT_ALG])
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")
    auth_state = await db.auth_state.find_one({"_id": "global"})
    if auth_state and payload.get("auth_epoch") != auth_state.get("epoch"):
        raise HTTPException(401, "Session expired")
    user = await db.users.find_one(
        {"id": payload["sub"]}, {"_id": 0, "password_hash": 0}
    )
    if not user:
        raise HTTPException(401, "User not found")
    if int(payload.get("tv", 0) or 0) != int(user.get("token_version", 0) or 0):
        raise HTTPException(401, "Session expired")
    user.pop("token_version", None)
    # Visualizador só escreve no que é pessoal: evento do dashboard,
    # a própria senha e as notificações do próprio navegador.
    personal_write = (
        (request.method == "POST" and request.url.path == "/api/dashboard/events")
        or (request.method == "PUT" and request.url.path == "/api/auth/password")
        or (
            request.method in ("POST", "DELETE")
            and request.url.path == "/api/notifications/push/subscribe"
        )
        or (
            request.method == "PUT"
            and request.url.path == "/api/notifications/push/preferences"
        )
        or (
            request.method in ("POST", "PUT", "DELETE")
            and request.url.path.startswith("/api/notifications/custom")
        )
    )
    if (
        request.method not in ("GET", "HEAD", "OPTIONS")
        and user.get("role") == "visualizador"
        and not personal_write
    ):
        raise HTTPException(403, "Seu acesso permite apenas visualizar o sistema")
    return user

async def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(403, "Admin only")
    return user

def strip_mongo(doc: dict) -> dict:
    if doc and "_id" in doc:
        doc.pop("_id", None)
    return doc

async def _prepare_trip(doc: dict) -> dict:
    destinations = doc.get("destinations") or []
    if not isinstance(destinations, list):
        raise HTTPException(400, "A lista de destinos é inválida")
    if not destinations and doc.get("destination_type") and doc.get("destination_id"):
        destinations = [{
            "destination_type": doc["destination_type"],
            "destination_id": doc["destination_id"],
        }]
    for field, label in (("km", "quilometragem"), ("amount", "outros gastos"),
                         ("daily_allowance", "diária"), ("avg_consumption", "consumo médio")):
        raw = doc.get(field)
        if raw in (None, ""):
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError) as error:
            raise HTTPException(400, f"Informe um valor válido para {label}") from error
        if not math.isfinite(value) or value < 0:
            raise HTTPException(400, f"O valor de {label} deve ser não negativo")
        doc[field] = value
    resolved_destinations = []
    route_stops = []
    destination_names = []
    for stop in destinations:
        destination_type = stop.get("destination_type")
        destination_id = stop.get("destination_id")
        if destination_type not in ("cliente", "fornecedor") or not destination_id:
            raise HTTPException(400, "Informe um cliente ou fornecedor válido para cada destino")
        collection = db.customers if destination_type == "cliente" else db.suppliers
        destination = await collection.find_one({"id": destination_id}, {"_id": 0})
        if not destination:
            raise HTTPException(404, "Cliente ou fornecedor não encontrado")
        distance = max(float(destination.get("distance_km") or 0), 0)
        round_trip = max(float(destination.get("round_trip_km") or 0), 0)
        name = destination.get("name") or "Destino"
        address = destination.get("address") or name
        resolved_destinations.append({
            "destination_type": destination_type,
            "destination_id": destination_id,
            "name": name,
            "address": address,
            "cep": destination.get("cep"),
            "distance_km": distance,
            "round_trip_km": round_trip,
        })
        destination_names.append(name)
        route_stops.append(address)
    if resolved_destinations:
        doc["destinations"] = resolved_destinations
        first_destination = resolved_destinations[0]
        doc["destination_type"] = first_destination["destination_type"]
        doc["destination_id"] = first_destination["destination_id"]
        circuit_km = await _trip_circuit_km(resolved_destinations)
        if circuit_km is None:
            circuit_km = sum(
                stop["round_trip_km"] or stop["distance_km"] * 2
                for stop in resolved_destinations
            )
        doc["km"] = round(circuit_km, 2)
        doc["route"] = "Depósito → " + " → ".join(route_stops) + " → Depósito"
        doc["description"] = doc.get("description") or f"Viagem até {', '.join(destination_names)}"

    vehicle_id = doc.get("vehicle_id")
    vehicle_fuels = []
    if vehicle_id:
        vehicle = await db.vehicles.find_one({"id": vehicle_id, "active": {"$ne": False}}, {"_id": 0})
        if not vehicle:
            raise HTTPException(400, "Veículo não encontrado ou inativo")
        doc["vehicle_name"] = vehicle["name"]
        vehicle_fuels = vehicle.get("fuel_types") or ([vehicle["fuel_type"]] if vehicle.get("fuel_type") else [])
        if vehicle_fuels:
            if doc.get("fuel_type") and doc["fuel_type"] not in vehicle_fuels:
                raise HTTPException(400, "Combustível não cadastrado para este veículo")
            doc["fuel_type"] = doc.get("fuel_type") or vehicle_fuels[0]
        doc["avg_consumption"] = float(doc.get("avg_consumption") or vehicle.get("avg_consumption") or 0)
    trip_fuel_unit = "m³" if doc.get("fuel_type") == "GNV" else "L"
    consumption = float(doc.get("avg_consumption") or 0)
    km = max(float(doc.get("km") or 0), 0)
    estimated_quantity = round(km / consumption, 2) if consumption > 0 else 0
    doc["fuel_quantity_unit"] = trip_fuel_unit
    doc["estimated_fuel_quantity"] = estimated_quantity
    doc["estimated_fuel_liters"] = estimated_quantity if trip_fuel_unit == "L" else 0
    fillup_records = doc.get("fuelings") or []
    if not isinstance(fillup_records, list) or any(not isinstance(fillup, dict) for fillup in fillup_records):
        raise HTTPException(400, "A lista de abastecimentos é inválida")
    price = max(float(doc.get("fuel_price_per_unit") or doc.get("fuel_price_per_liter") or 0), 0)
    settings = None
    if (price == 0 or fillup_records) and doc.get("fuel_type"):
        settings = await db.settings.find_one({"id": "singleton"}, {"_id": 0, "fuel_prices": 1})
    if price == 0 and doc.get("fuel_type"):
        price = max(float((settings or {}).get("fuel_prices", {}).get(doc["fuel_type"]) or 0), 0)
    doc["fuel_price_per_unit"] = price
    doc["fuel_price_per_liter"] = price
    try:
        daily_allowance = float(doc.get("daily_allowance") or 0)
    except (TypeError, ValueError) as error:
        raise HTTPException(400, "Informe um valor válido para a diária") from error
    if not math.isfinite(daily_allowance) or daily_allowance < 0:
        raise HTTPException(400, "A diária deve ser um valor não negativo")
    doc["daily_allowance"] = daily_allowance
    fuelings = []
    fuel_quantities = {}
    for fillup in fillup_records:
        fuel_type = fillup.get("fuel_type") or doc.get("fuel_type")
        if fuel_type not in FUEL_TYPES:
            raise HTTPException(400, "Combustível inválido no abastecimento")
        if vehicle_fuels and fuel_type not in vehicle_fuels:
            raise HTTPException(400, "Combustível do abastecimento não cadastrado para este veículo")
        fillup_unit = "m³" if fuel_type == "GNV" else "L"
        configured_fillup_price = (settings or {}).get("fuel_prices", {}).get(fuel_type, 0)
        try:
            default_fillup_price = price if fuel_type == doc.get("fuel_type") else configured_fillup_price
            fillup_price = float(fillup.get("price_per_unit") or fillup.get("price_per_liter") or default_fillup_price)
            amount = float(fillup.get("amount") or 0)
        except (TypeError, ValueError) as error:
            raise HTTPException(400, "Informe valores válidos para cada abastecimento") from error
        if not math.isfinite(fillup_price) or fillup_price < 0 or not math.isfinite(amount) or amount < 0:
            raise HTTPException(400, "Os valores dos abastecimentos devem ser não negativos")
        quantity = round(amount / fillup_price, 2) if fillup_price > 0 else 0
        fuel_quantities.setdefault(fuel_type, {"quantity": 0, "unit": fillup_unit, "amount": 0})
        fuel_quantities[fuel_type]["quantity"] = round(fuel_quantities[fuel_type]["quantity"] + quantity, 2)
        fuel_quantities[fuel_type]["amount"] = round(fuel_quantities[fuel_type]["amount"] + amount, 2)
        fuelings.append({
            "amount": amount,
            "price_per_unit": fillup_price,
            "price_per_liter": fillup_price,
            "fuel_type": fuel_type,
            "quantity": quantity,
            "unit": fillup_unit,
            "liters": quantity if fillup_unit == "L" else 0,
        })
    doc["fuelings"] = fuelings
    doc["fuel_quantities"] = fuel_quantities
    fuel_consumption_by_type = {}
    if consumption > 0 and km > 0:
        remaining_km = km
        available_fuels = []
        if doc.get("fuel_type"):
            available_fuels.append(doc["fuel_type"])
        available_fuels.extend(
            fillup["fuel_type"] for fillup in fuelings
            if fillup["fuel_type"] not in available_fuels
        )
        for fuel_type in available_fuels:
            available_quantity = (
                estimated_quantity if not fuelings
                else fuel_quantities.get(fuel_type, {}).get("quantity", 0)
            )
            quantity_used = min(available_quantity, remaining_km / consumption)
            distance_covered = min(remaining_km, quantity_used * consumption)
            if quantity_used > 0:
                fuel_consumption_by_type[fuel_type] = {
                    "quantity": round(quantity_used, 2),
                    "unit": "m³" if fuel_type == "GNV" else "L",
                    "distance_km": round(distance_covered, 2),
                }
                remaining_km = max(remaining_km - distance_covered, 0)
    doc["fuel_consumption_by_type"] = fuel_consumption_by_type
    if fuelings:
        doc["fuel_cost"] = round(sum(float(fillup["amount"]) for fillup in fuelings), 2)
        selected_quantity = fuel_quantities.get(doc.get("fuel_type"), {}).get("quantity", 0)
        doc["fuel_quantity"] = selected_quantity
        doc["fuel_liters"] = selected_quantity if trip_fuel_unit == "L" else 0
        selected_cost = sum(fillup["amount"] for fillup in fuelings if fillup["fuel_type"] == doc.get("fuel_type"))
        if selected_quantity > 0:
            doc["fuel_price_per_unit"] = round(selected_cost / selected_quantity, 2)
            doc["fuel_price_per_liter"] = doc["fuel_price_per_unit"]
    else:
        doc["fuel_quantity"] = estimated_quantity
        doc["fuel_liters"] = estimated_quantity if trip_fuel_unit == "L" else 0
        if price > 0:
            doc["fuel_cost"] = round(estimated_quantity * price, 2)
    toll_records = doc.get("tolls") or []
    if not isinstance(toll_records, list) or any(not isinstance(toll, dict) for toll in toll_records):
        raise HTTPException(400, "A lista de pedágios é inválida")
    if toll_records:
        tolls = []
        for toll in toll_records:
            try:
                amount = float(toll.get("amount") or 0)
            except (TypeError, ValueError) as error:
                raise HTTPException(400, "Informe um valor válido para cada pedágio") from error
            if not math.isfinite(amount) or amount < 0:
                raise HTTPException(400, "Os valores dos pedágios devem ser não negativos")
            tolls.append({
                "description": toll.get("description") or "",
                "amount": amount,
            })
        doc["tolls"] = tolls
        doc["toll_cost"] = round(sum(toll["amount"] for toll in tolls), 2)
    # Fechamento: combustíveis (todos) + pedágios + diária + outros = total.
    doc["total_cost"] = round(
        float(doc.get("fuel_cost") or 0)
        + float(doc.get("toll_cost") or 0)
        + float(doc.get("daily_allowance") or 0)
        + float(doc.get("amount") or 0),
        2,
    )
    doc["cost_per_km"] = round(doc["total_cost"] / km, 2) if km > 0 else 0
    return doc

async def _prepare_maintenance(doc: dict) -> dict:
    vehicle_id = doc.get("vehicle_id")
    if not vehicle_id:
        return doc
    vehicle = await db.vehicles.find_one(
        {"id": vehicle_id},
        {"_id": 0},
    )
    if not vehicle:
        raise HTTPException(400, "Veículo não encontrado")
    doc["vehicle_model"] = " · ".join(
        value for value in (vehicle.get("name"), vehicle.get("model")) if value
    )
    doc["plate"] = vehicle.get("plate") or ""
    doc["km"] = float(vehicle.get("current_km") or 0)
    return doc

async def _change_vehicle_km(vehicle_id: Optional[str], delta: float, *, required: bool = False):
    if not vehicle_id or not delta:
        return
    result = await db.vehicles.update_one({"id": vehicle_id}, {"$inc": {"current_km": delta}})
    if required and result.matched_count == 0:
        raise HTTPException(400, "Veículo não encontrado")

# ---------- Models ----------
class LoginIn(BaseModel):
    email: EmailStr
    password: str

class UserCreate(BaseModel):
    email: EmailStr
    password: str
    name: str
    role: str = "vendedor"  # admin | vendedor | visualizador
    vendor_id: Optional[str] = None

class DashboardEventCreate(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    event_date: str

class DashboardEventArchive(BaseModel):
    archived: bool

class UserRegister(BaseModel):
    email: EmailStr
    password: str
    name: str
    invite_code: str

class BootstrapAdmin(BaseModel):
    email: EmailStr
    password: str = Field(min_length=12, max_length=72)
    name: str = Field(min_length=1, max_length=120)

class AdminPasswordReset(BaseModel):
    email: EmailStr
    new_password: str = Field(min_length=12, max_length=72)

class InviteCreate(BaseModel):
    expires_in_days: int = Field(default=7, ge=1, le=30)

class PasswordChange(BaseModel):
    current_password: str
    new_password: str

class UserOut(BaseModel):
    id: str
    email: str
    name: str
    role: str

class Category(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    color: str = "#4B5320"
    icon: str = "Package"
    parent_id: Optional[str] = None  # subcategoria
    size_grid: Optional[str] = None  # ROUPA | CALCADOS | NONE
    created_at: str = Field(default_factory=now_iso)

class SizeGrid(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    sizes: List[str] = []
    active: bool = True

class Supplier(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    cnpj: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    cep: Optional[str] = None
    address_number: Optional[str] = None
    address: Optional[str] = None
    distance_km: float = 0
    round_trip_km: float = 0
    notes: Optional[str] = None
    created_at: str = Field(default_factory=now_iso)

class ProductSize(BaseModel):
    size: str
    stock: float = 0
    stock_min: float = 0

class ProductMeasurement(BaseModel):
    model_config = ConfigDict(extra="ignore")
    size: str = ""  # tamanho da grade a que a medida pertence ("" = formato antigo)
    name: str = ""
    value: str = ""
    unit: str = "cm"

class CustomerProductPrice(BaseModel):
    model_config = ConfigDict(extra="ignore")
    product_id: str = ""
    price: float = Field(default=0, ge=0, allow_inf_nan=False)

class Product(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    sku: str
    category_id: Optional[str] = None
    subcategory_id: Optional[str] = None
    color: Optional[str] = None
    brand: Optional[str] = None
    cost: float = Field(default=0, ge=0, allow_inf_nan=False)
    price: float = Field(default=0, ge=0, allow_inf_nan=False)
    commission: float = Field(default=1, ge=0, allow_inf_nan=False)
    shelf: Optional[str] = None
    photo_url: Optional[str] = None
    sizes: List[ProductSize] = []
    measurements: List[ProductMeasurement] = []  # medidas por tamanho: cintura do P, do M...
    linked_ids: List[str] = []  # componentes usados para montagem e desmontagem reversa
    created_at: str = Field(default_factory=now_iso)

class Customer(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str  # Nome / Loja
    nome_guerra: Optional[str] = None
    cpf: Optional[str] = None
    patente_om: Optional[str] = None
    phone: Optional[str] = None
    cep: Optional[str] = None
    address_number: Optional[str] = None
    address: Optional[str] = None
    # Complemento de moradia (não entra na geocodificação/distância)
    housing_type: Optional[str] = None  # CASA | APARTAMENTO
    address_block: Optional[str] = None
    address_apartment: Optional[str] = None
    distance_km: float = 0
    round_trip_km: float = 0
    signature: Optional[str] = None
    sizes_fit: Optional[str] = None
    product_prices: List[CustomerProductPrice] = []  # preço específico por produto p/ este cliente
    total_spent: float = 0
    created_at: str = Field(default_factory=now_iso)

class CustomerDistanceInput(BaseModel):
    address: str = Field(min_length=3, max_length=500)
    cep: str = Field(min_length=8, max_length=9)
    logradouro: Optional[str] = Field(default=None, max_length=200)
    bairro: Optional[str] = Field(default=None, max_length=120)
    localidade: Optional[str] = Field(default=None, max_length=120)
    uf: Optional[str] = Field(default=None, max_length=2)
    address_number: Optional[str] = Field(default=None, max_length=30)

class DeliveryRouteInput(BaseModel):
    order_ids: List[str] = Field(default_factory=list, max_length=50)

class OrderItem(BaseModel):
    product_id: str
    sku: Optional[str] = None
    name: str
    size: Optional[str] = None
    qty: float = 1
    unit_price: float = 0
    commission_value: float = Field(default=1, ge=0, allow_inf_nan=False)
    subtotal: float = 0

class ReturnItem(BaseModel):
    product_id: str
    sku: Optional[str] = None
    name: str
    size: Optional[str] = None
    qty: float = 1
    reason: Optional[str] = None

class Order(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    number: int = 0
    type: str = "VENDA"  # VENDA | TROCA | DEVOLUCAO | ORCAMENTO
    status: str = "Anotado"  # Anotado | Separado | Entregue | Retirado | Cancelado
    customer_id: Optional[str] = None
    customer_name: Optional[str] = None
    vendor_id: Optional[str] = None
    vendor_name: Optional[str] = None
    items: List[OrderItem] = []
    returned_items: List[ReturnItem] = []  # for exibition on print
    exchanged_items: List[ReturnItem] = []
    original_order_id: Optional[str] = None  # for troca/dev vinculada
    avulsa: bool = False
    discount: float = Field(default=0, ge=0, allow_inf_nan=False)
    total: float = Field(default=0, ge=0, allow_inf_nan=False)
    payment: str = "PIX"
    notes: Optional[str] = None
    expected_date: Optional[str] = None
    payment_due_date: Optional[str] = None  # vencimento quando payment == "Prazo"
    idempotency_key: Optional[str] = None  # chave de criação (header Idempotency-Key)
    created_by: Optional[str] = None
    vehicle_id: Optional[str] = None
    vehicle_name: Optional[str] = None
    delivery_type: Optional[str] = None  # ENTREGA | RETIRADA | CORREIO | A_PE | UBER
    uber_plate: Optional[str] = None  # placa do carro do Uber que retirou
    uber_car_model: Optional[str] = None  # modelo do carro do Uber
    uber_pickup_at: Optional[str] = None  # horário da retirada pelo Uber (ISO local)
    invoice_number: Optional[str] = None  # número da nota fiscal (opcional)
    signature: Optional[str] = None
    signer_name: Optional[str] = None
    whatsapp_shared_at: Optional[str] = None
    whatsapp_share_count: int = 0
    stock_applied: bool = False
    created_at: str = Field(default_factory=now_iso)
    log: List[str] = []  # log de desmontagem etc

class Vehicle(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    model: Optional[str] = None
    plate: Optional[str] = None
    fuel_type: Optional[str] = None
    fuel_types: List[str] = []
    avg_consumption: float = 0
    current_km: float = 0
    active: bool = True
    created_at: str = Field(default_factory=now_iso)

class StockMovement(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    product_id: str
    product_name: str
    sku: Optional[str] = None
    size: Optional[str] = None
    stock_size: Optional[str] = None
    qty: float = 0
    # ENTRADA | SAIDA | AVARIA | DESMONTAGEM_* | MONTAGEM_* | ESTORNO
    kind: str = "ENTRADA"
    reason: Optional[str] = None
    nf: Optional[str] = None
    order_id: Optional[str] = None
    # Rastreabilidade: quem lançou e o saldo do tamanho antes/depois.
    # Movimentos antigos não têm esses campos (leitura compatível).
    created_by: Optional[str] = None
    created_by_name: Optional[str] = None
    previous_quantity: Optional[float] = None
    quantity_after: Optional[float] = None
    stock_delta: Optional[float] = None
    # Estorno: o movimento original nunca é apagado; ele é marcado como
    # estornado e um movimento ESTORNO (reversal_of) desfaz o efeito.
    reversal_of: Optional[str] = None
    reversed_at: Optional[str] = None
    reversed_by: Optional[str] = None
    reversed_by_name: Optional[str] = None
    reversal_movement_id: Optional[str] = None
    idempotency_key: Optional[str] = None
    idempotency_fingerprint: Optional[str] = None
    stock_applied: Optional[bool] = None
    created_at: str = Field(default_factory=now_iso)

class StockCountItem(BaseModel):
    product_id: str
    size: str
    quantity: float = Field(ge=0, allow_inf_nan=False)

class StockCountRequest(BaseModel):
    items: List[StockCountItem]
    idempotency_key: Optional[str] = None

class TripDestination(BaseModel):
    destination_type: str
    destination_id: str
    name: Optional[str] = None
    address: Optional[str] = None
    distance_km: float = 0

class TripFueling(BaseModel):
    amount: float = Field(default=0, ge=0, allow_inf_nan=False)
    price_per_liter: float = Field(default=0, ge=0, allow_inf_nan=False)
    price_per_unit: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    fuel_type: Optional[str] = None

class TripToll(BaseModel):
    description: Optional[str] = None
    amount: float = Field(default=0, ge=0, allow_inf_nan=False)

class Expense(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    type: str = "INSUMO"  # INSUMO | VIAGEM | MANUTENCAO
    description: str
    amount: float = 0
    quantity: float = 0
    remaining_quantity: float = 0
    consumption_log: List[dict] = []
    paid: bool = False
    paid_at: Optional[str] = None
    paid_by: Optional[str] = None
    unit: Optional[str] = None
    supplier_id: Optional[str] = None
    destination_type: Optional[str] = None
    destination_id: Optional[str] = None
    destinations: List[TripDestination] = []
    vehicle_id: Optional[str] = None
    vehicle_name: Optional[str] = None
    date: str = Field(default_factory=now_iso)
    # Viagem
    fuel_type: Optional[str] = None
    fuelings: List[TripFueling] = []
    fuel_cost: float = 0
    toll_cost: float = 0
    tolls: List[TripToll] = []
    daily_allowance: float = 0
    avg_consumption: Optional[float] = None
    fuel_liters: float = 0
    estimated_fuel_liters: float = 0
    fuel_price_per_liter: float = 0
    fuel_quantity: float = 0
    estimated_fuel_quantity: float = 0
    fuel_quantity_unit: str = "L"
    fuel_price_per_unit: float = 0
    fuel_quantities: dict = Field(default_factory=dict)
    fuel_consumption_by_type: dict = Field(default_factory=dict)
    total_cost: float = 0
    cost_per_km: float = 0
    km: float = 0
    odometer_km: Optional[float] = None
    day_close_date: Optional[str] = None
    route: Optional[str] = None
    # Manutencao
    plate: Optional[str] = None
    vehicle_model: Optional[str] = None
    next_review_date: Optional[str] = None

class Commission(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    order_id: str
    order_number: int
    vendor_id: Optional[str] = None
    vendor_name: Optional[str] = None
    items_count: int = 0
    amount: float = 0
    paid: bool = False
    created_at: str = Field(default_factory=now_iso)

class PaymentStatusInput(BaseModel):
    expense_ids: List[str] = Field(default_factory=list, max_length=5000)
    commission_ids: List[str] = Field(default_factory=list, max_length=5000)
    paid: bool

class PaymentCycleCloseInput(BaseModel):
    expense_ids: List[str] = Field(default_factory=list, max_length=5000)
    commission_ids: List[str] = Field(default_factory=list, max_length=5000)

class OrderNumberSequenceUpdate(BaseModel):
    current_number: int = Field(ge=0, le=999_999_999)

class DayClosureInput(BaseModel):
    vehicle_id: str
    current_km: float = Field(ge=0)

class ManualMontageInput(BaseModel):
    size: str
    qty: int = Field(default=1, ge=1)
    idempotency_key: Optional[str] = None

class DataResetInput(BaseModel):
    groups: List[str]

class PushSubscriptionKeys(BaseModel):
    p256dh: str = Field(min_length=1, max_length=256)
    auth: str = Field(min_length=1, max_length=128)

class PushSubscriptionInput(BaseModel):
    endpoint: str = Field(min_length=1, max_length=2048)
    keys: PushSubscriptionKeys

class CustomNoticeInput(BaseModel):
    model_config = ConfigDict(extra="ignore")
    title: str = ""
    message: str = ""
    time: str = ""
    repeat: bool = False
    weekdays: List[int] = Field(default_factory=list)
    date: Optional[str] = None
    enabled: bool = True

class Settings(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = "singleton"
    store_name: str = "LOKAL MILITAR"
    store_subtitle: str = "Fardas e Artigos Militares"
    store_full_name: str = "Lokal Comercio de Artigos do Vestuario LTDA"
    cnpj: str = "27.863.152/0001-74"
    phone: str = "(21) 00000-0000"
    instagram: str = "@lokalmilitar"
    address: str = DEFAULT_DEPOT_ADDRESS
    pix_key: str = ""
    fuel_prices: dict = Field(default_factory=lambda: DEFAULT_FUEL_PRICES.copy())
    background_color: str = "#F5F0E6"
    print_header_html: str = ""
    print_footer_text: str = "Obrigado pela preferência! - Lokal Militar"

ACTIVE_STATUSES = ("Anotado", "Aprovado", "Separado", "Entregue", "Retirado")

class Vendor(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(default_factory=new_id)
    name: str
    phone: Optional[str] = None
    cpf: Optional[str] = None
    cep: Optional[str] = None
    address_number: Optional[str] = None
    address: Optional[str] = None
    distance_km: float = 0
    round_trip_km: float = 0
    signature: Optional[str] = None
    created_at: str = Field(default_factory=now_iso)

async def _validate_catalog_extras(coll_name: str, document: dict) -> None:
    """Medidas do produto e preços por cliente, validados no servidor."""
    try:
        if coll_name == "products" and "measurements" in document:
            document["measurements"] = normalize_measurements(
                document.get("measurements"), document.get("sizes")
            )
        if coll_name == "customers" and "product_prices" in document:
            product_ids = {
                product["id"]
                async for product in db.products.find({}, {"_id": 0, "id": 1})
            }
            document["product_prices"] = normalize_customer_product_prices(
                document.get("product_prices"), product_ids
            )
    except ValueError as error:
        raise HTTPException(400, str(error)) from error

# ---------- Simple generic CRUD factory ----------
def make_crud(coll_name: str, Model, route_name: Optional[str] = None):
    router = APIRouter(prefix=f"/{route_name or coll_name}")

    @router.get("")
    async def list_all(user: dict = Depends(get_current_user)):
        projection = {"_id": 0, **({"signature": 0} if coll_name == "vendors" else {})}
        docs = await db[coll_name].find({}, projection).to_list(5000)
        if coll_name == "vendors" and user.get("role") != "admin":
            for doc in docs:
                if doc.get("cpf"):
                    doc["cpf"] = "***.***.***-**"
        return docs

    @router.post("")
    async def create(payload: dict, user: dict = Depends(get_current_user)):
        obj = Model(**payload)
        doc = obj.model_dump()
        if coll_name == "products":
            commission = float(doc.get("commission", 1))
            if not math.isfinite(commission) or commission < 0:
                raise HTTPException(400, "A comissão do produto deve ser um valor não negativo")
            doc["commission"] = commission
        if coll_name == "vehicles":
            fuel_types = doc.get("fuel_types") or ([doc["fuel_type"]] if doc.get("fuel_type") else [])
            if any(fuel_type not in FUEL_TYPES for fuel_type in fuel_types):
                raise HTTPException(400, "Combustível inválido")
            doc["fuel_types"] = fuel_types
            doc["fuel_type"] = fuel_types[0] if fuel_types else None
        if coll_name == "expenses":
            doc.update({"paid": False, "paid_at": None, "paid_by": None})
        if coll_name == "vendors" and doc.get("signature"):
            signature = doc["signature"]
            if not isinstance(signature, str) or not signature.startswith("data:image/png;base64,") or len(signature) > 1_500_000:
                raise HTTPException(400, "Assinatura do vendedor inválida")
        if coll_name == "expenses" and doc.get("type") == "INSUMO":
            if "remaining_quantity" not in payload:
                doc["remaining_quantity"] = max(float(doc.get("quantity") or 0), 0)
        if coll_name == "expenses" and doc.get("type") == "VIAGEM":
            doc = await _prepare_trip(doc)
        if coll_name == "expenses" and doc.get("type") == "MANUTENCAO":
            doc = await _prepare_maintenance(doc)
        await _validate_catalog_extras(coll_name, doc)
        await db[coll_name].insert_one(doc)
        if coll_name == "expenses" and doc.get("type") == "VIAGEM":
            await _change_vehicle_km(doc.get("vehicle_id"), float(doc.get("km") or 0), required=bool(doc.get("vehicle_id")))
        return strip_mongo(doc)

    @router.get("/{item_id}")
    async def get_one(item_id: str, user: dict = Depends(get_current_user)):
        doc = await db[coll_name].find_one({"id": item_id}, {"_id": 0})
        if not doc:
            raise HTTPException(404, "Not found")
        if coll_name == "vendors" and user.get("role") != "admin":
            if doc.get("cpf"):
                doc["cpf"] = "***.***.***-**"
            if user.get("vendor_id") != item_id:
                doc.pop("signature", None)
        return doc

    @router.put("/{item_id}")
    async def update(item_id: str, payload: dict, user: dict = Depends(get_current_user)):
        allowed_fields = set(Model.model_fields) - {"id", "created_at"}
        payload = {key: value for key, value in payload.items() if key in allowed_fields}
        if coll_name == "expenses":
            for field in ("paid", "paid_at", "paid_by"):
                payload.pop(field, None)
        if coll_name == "products" and "commission" in payload:
            try:
                commission = float(payload["commission"])
            except (TypeError, ValueError) as error:
                raise HTTPException(400, "Informe um valor válido para a comissão do produto") from error
            if not math.isfinite(commission) or commission < 0:
                raise HTTPException(400, "A comissão do produto deve ser um valor não negativo")
            payload["commission"] = commission
        if coll_name == "vehicles":
            current = await db.vehicles.find_one({"id": item_id}, {"_id": 0})
            if not current:
                raise HTTPException(404, "Not found")
            updated = {**current, **payload}
            fuel_types = updated.get("fuel_types") or ([updated["fuel_type"]] if updated.get("fuel_type") else [])
            if any(fuel_type not in FUEL_TYPES for fuel_type in fuel_types):
                raise HTTPException(400, "Combustível inválido")
            payload["fuel_types"] = fuel_types
            payload["fuel_type"] = fuel_types[0] if fuel_types else None
        if coll_name == "vendors" and payload.get("signature"):
            signature = payload["signature"]
            if not isinstance(signature, str) or not signature.startswith("data:image/png;base64,") or len(signature) > 1_500_000:
                raise HTTPException(400, "Assinatura do vendedor inválida")
        old = None
        if coll_name == "expenses":
            old = await db.expenses.find_one({"id": item_id}, {"_id": 0})
            if not old:
                raise HTTPException(404, "Not found")
            updated = {**old, **payload}
            if updated.get("type") == "VIAGEM":
                updated = await _prepare_trip(updated)
            if updated.get("type") == "MANUTENCAO" and (
                old.get("type") != "MANUTENCAO"
                or updated.get("vehicle_id") != old.get("vehicle_id")
            ):
                updated = await _prepare_maintenance(updated)
            elif updated.get("type") == "MANUTENCAO":
                for key in ("vehicle_model", "plate", "km"):
                    if key in old:
                        updated[key] = old[key]
            payload = {key: value for key, value in updated.items() if key != "id"}
        payload = {
            key: value
            for key, value in payload.items()
            if key in set(Model.model_fields) - {"id", "created_at"}
        }
        await _validate_catalog_extras(coll_name, payload)
        res = await db[coll_name].update_one({"id": item_id}, {"$set": payload})
        if res.matched_count == 0:
            raise HTTPException(404, "Not found")
        if coll_name == "expenses" and old:
            old_km = float(old.get("km") or 0) if old.get("type") == "VIAGEM" else 0
            new_km = float(payload.get("km") or 0) if payload.get("type") == "VIAGEM" else 0
            old_vehicle = old.get("vehicle_id") if old.get("type") == "VIAGEM" else None
            new_vehicle = payload.get("vehicle_id") if payload.get("type") == "VIAGEM" else None
            if old_vehicle == new_vehicle:
                await _change_vehicle_km(old_vehicle, new_km - old_km)
            else:
                await _change_vehicle_km(old_vehicle, -old_km)
                await _change_vehicle_km(new_vehicle, new_km)
        doc = await db[coll_name].find_one({"id": item_id}, {"_id": 0})
        return doc

    @router.delete("/{item_id}")
    async def delete(item_id: str, request: Request, user: dict = Depends(require_admin)):
        old = await db[coll_name].find_one({"id": item_id}, {"_id": 0}) if coll_name == "expenses" else None
        if coll_name == "vendors" and await db.users.find_one({"vendor_id": item_id}):
            raise HTTPException(400, "Desvincule o vendedor da conta de acesso antes de excluí-lo")
        res = await db[coll_name].delete_one({"id": item_id})
        if res.deleted_count:
            if coll_name == "products":
                # Preço específico apontando para produto excluído sai das listas.
                await db.customers.update_many(
                    {"product_prices.product_id": item_id},
                    {"$pull": {"product_prices": {"product_id": item_id}}},
                )
            await audit_log("record.delete", user, request, {"collection": coll_name, "item_id": item_id})
        if old and old.get("type") == "VIAGEM":
            await _change_vehicle_km(old.get("vehicle_id"), -float(old.get("km") or 0))
            await _refresh_day_closure(_business_date(old.get("date")), user)
        return {"deleted": res.deleted_count}

    return router

# ---------- Auth routes ----------
@api.get("/auth/mode")
async def auth_mode():
    return {"public_access": public_access_enabled()}

@api.post("/auth/login")
async def login(payload: LoginIn, request: Request):
    email = payload.email.lower()
    await check_auth_rate_limit("login", email, request)
    user = await db.users.find_one({"email": email})
    if not user or not verify_pw(payload.password, user.get("password_hash", "")):
        await record_auth_failure("login", email, request)
        await audit_log("auth.login_failure", request=request, details={"email": email})
        raise HTTPException(401, "Credenciais inválidas")
    await clear_auth_failures("login", email, request)
    auth_state = await db.auth_state.find_one({"_id": "global"})
    token = create_token(
        user["id"],
        user["email"],
        user.get("role", "vendedor"),
        auth_state.get("epoch") if auth_state else None,
        int(user.get("token_version", 0) or 0),
    )
    user.pop("_id", None)
    user.pop("password_hash", None)
    user.pop("token_version", None)
    await audit_log("auth.login_success", user, request)
    return {"access_token": token, "token_type": "bearer", "user": user}

@api.post("/auth/register")
async def register_user(payload: UserRegister, request: Request):
    validate_new_password(payload.password)
    email = payload.email.lower()
    await check_auth_rate_limit("register", email, request)
    if await db.users.find_one({"email": email}):
        raise HTTPException(400, "E-mail já cadastrado")
    invite_hash = hashlib.sha256(payload.invite_code.strip().encode()).hexdigest()
    claimed_at = now_iso()
    stale_claim_before = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
    claim_is_available = {
        "$or": [
            {"claimed_at": {"$exists": False}},
            {"claimed_at": {"$lt": stale_claim_before}},
        ]
    }
    invite = await db.registration_invites.find_one({
        "code_hash": invite_hash,
        "revoked_at": {"$exists": False},
        "used_at": {"$exists": False},
        "expires_at": {"$gt": claimed_at},
        **claim_is_available,
    })
    if not invite:
        await record_auth_failure("register", email, request)
        raise HTTPException(400, "Convite inválido, expirado ou já utilizado")
    claim = await db.registration_invites.update_one(
        {
            "id": invite["id"],
            "revoked_at": {"$exists": False},
            "used_at": {"$exists": False},
            "expires_at": {"$gt": claimed_at},
            **claim_is_available,
        },
        {"$set": {"claimed_at": claimed_at, "claimed_email": email}},
    )
    if claim.modified_count != 1:
        raise HTTPException(400, "Este convite já foi utilizado ou expirou")
    doc = {
        "id": new_id(),
        "email": email,
        "name": payload.name,
        "role": "visualizador",
        "pending": True,
        "password_hash": hash_pw(payload.password),
        "token_version": 0,
        "created_at": now_iso(),
    }
    try:
        await db.users.insert_one(doc)
        finalized = await db.registration_invites.update_one(
            {"id": invite["id"], "claimed_email": email, "used_at": {"$exists": False}, "revoked_at": {"$exists": False}},
            {"$set": {"used_at": now_iso(), "used_by": doc["id"]}, "$unset": {"claimed_at": "", "claimed_email": ""}},
        )
        if finalized.modified_count != 1:
            await db.users.delete_one({"id": doc["id"]})
            raise HTTPException(409, "Não foi possível confirmar o uso do convite")
    except HTTPException:
        raise
    except Exception:
        logging.exception("Falha ao criar usuário com convite %s", invite["id"])
        await db.registration_invites.update_one(
            {"id": invite["id"], "claimed_email": email, "used_at": {"$exists": False}},
            {"$unset": {"claimed_at": "", "claimed_email": ""}},
        )
        raise HTTPException(500, "Não foi possível concluir o cadastro")
    doc.pop("_id", None)
    doc.pop("password_hash", None)
    doc.pop("token_version", None)
    await clear_auth_failures("register", email, request)
    await audit_log("auth.register", doc, request)
    return doc

@api.post("/auth/bootstrap-admin")
async def bootstrap_admin(
    payload: BootstrapAdmin,
    request: Request,
    bootstrap_token: str = Header(..., alias="X-Admin-Bootstrap-Token"),
):
    expected_token = os.environ.get("ADMIN_BOOTSTRAP_TOKEN", "")
    if len(expected_token) < 32:
        raise HTTPException(404, "Not found")
    await check_auth_rate_limit("bootstrap_admin", str(payload.email).lower(), request)
    if not secrets.compare_digest(bootstrap_token, expected_token):
        await record_auth_failure("bootstrap_admin", str(payload.email).lower(), request)
        raise HTTPException(403, "Token inválido")
    if await db.users.count_documents({}) != 0:
        raise HTTPException(409, "A inicialização já foi concluída")

    lock_id = "initial-admin"
    try:
        await db.admin_bootstrap.insert_one({"_id": lock_id, "created_at": now_iso()})
    except DuplicateKeyError as exc:
        raise HTTPException(409, "A inicialização já foi iniciada") from exc

    try:
        if await db.users.count_documents({}) != 0:
            await db.admin_bootstrap.delete_one({"_id": lock_id})
            raise HTTPException(409, "A inicialização já foi concluída")
        name = payload.name.strip()
        if not name:
            await db.admin_bootstrap.delete_one({"_id": lock_id})
            raise HTTPException(422, "Informe um nome")
        email = str(payload.email).lower()
        doc = {
            "id": new_id(),
            "email": email,
            "name": name,
            "role": "admin",
            "password_hash": hash_pw(payload.password),
            "token_version": 0,
            "created_at": now_iso(),
        }
        await db.users.insert_one(doc)
    except HTTPException:
        raise
    except Exception:
        logging.exception("Falha ao criar o administrador inicial")
        await db.admin_bootstrap.delete_one({"_id": lock_id})
        raise HTTPException(500, "Não foi possível criar o administrador inicial")

    await clear_auth_failures("bootstrap_admin", email, request)
    await audit_log("auth.bootstrap_admin", doc, request)
    return {"id": doc["id"], "email": doc["email"], "name": doc["name"], "role": "admin"}

@api.post("/auth/reset-admin-password")
async def reset_admin_password(
    payload: AdminPasswordReset,
    request: Request,
    reset_token: str = Header(..., alias="X-Admin-Reset-Token"),
):
    expected_token = os.environ.get("ADMIN_PASSWORD_RESET_TOKEN", "")
    if len(expected_token) < 32:
        raise HTTPException(404, "Not found")
    await check_auth_rate_limit("reset_admin_password", str(payload.email).lower(), request)
    if not secrets.compare_digest(reset_token, expected_token):
        await record_auth_failure("reset_admin_password", str(payload.email).lower(), request)
        raise HTTPException(403, "Token inválido")

    admin = await db.users.find_one(
        {"email": str(payload.email).lower(), "role": "admin"},
        {"_id": 0, "id": 1, "email": 1},
    )
    if not admin:
        raise HTTPException(404, "Administrador não encontrado")

    lock_id = "initial-admin-password-reset"
    try:
        await db.admin_bootstrap.insert_one({"_id": lock_id, "created_at": now_iso()})
    except DuplicateKeyError as exc:
        raise HTTPException(409, "A redefinição já foi utilizada") from exc

    try:
        result = await db.users.update_one(
            {"id": admin["id"], "role": "admin"},
            {
                "$set": {"password_hash": hash_pw(payload.new_password)},
                "$inc": {"token_version": 1},
            },
        )
        if result.matched_count != 1:
            await db.admin_bootstrap.delete_one({"_id": lock_id})
            raise HTTPException(404, "Administrador não encontrado")
    except HTTPException:
        raise
    except Exception:
        logging.exception("Falha ao redefinir a senha do administrador")
        await db.admin_bootstrap.delete_one({"_id": lock_id})
        raise HTTPException(500, "Não foi possível redefinir a senha")

    await clear_auth_failures("reset_admin_password", admin["email"], request)
    await audit_log("auth.reset_admin_password", admin, request)
    return {"password_reset": True, "email": admin["email"]}

@api.post("/auth/invitations")
async def create_registration_invite(
    payload: InviteCreate,
    request: Request,
    user: dict = Depends(require_admin),
):
    code = secrets.token_urlsafe(32)
    doc = {
        "id": new_id(),
        "code_hash": hashlib.sha256(code.encode()).hexdigest(),
        "created_by": user["id"],
        "created_at": now_iso(),
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=payload.expires_in_days)).isoformat(),
    }
    await db.registration_invites.insert_one(doc)
    await audit_log("auth.invitation_create", user, request, {"invite_id": doc["id"]})
    return {
        "id": doc["id"],
        "code": code,
        "created_at": doc["created_at"],
        "expires_at": doc["expires_at"],
        "expires_in_days": payload.expires_in_days,
    }

@api.get("/auth/invitations")
async def list_registration_invites(user: dict = Depends(require_admin)):
    docs = await db.registration_invites.find({}, {"_id": 0, "code_hash": 0}).sort("created_at", -1).to_list(500)
    return docs

@api.delete("/auth/invitations/{invite_id}")
async def revoke_registration_invite(invite_id: str, request: Request, user: dict = Depends(require_admin)):
    result = await db.registration_invites.update_one(
        {"id": invite_id, "used_at": {"$exists": False}, "revoked_at": {"$exists": False}},
        {"$set": {"revoked_at": now_iso(), "revoked_by": user["id"]}, "$unset": {"claimed_at": "", "claimed_email": ""}},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Convite ativo não encontrado")
    await audit_log("auth.invitation_revoke", user, request, {"invite_id": invite_id})
    return {"revoked": True}

@api.get("/auth/me")
async def me(user: dict = Depends(get_current_user)):
    return user

@api.put("/auth/password")
async def change_password(payload: PasswordChange, request: Request, user: dict = Depends(get_current_user)):
    stored_user = await db.users.find_one({"id": user["id"]})
    if not stored_user or not verify_pw(payload.current_password, stored_user.get("password_hash", "")):
        raise HTTPException(400, "Senha atual incorreta")
    validate_new_password(payload.new_password)
    await db.users.update_one(
        {"id": user["id"]},
        {
            "$set": {"password_hash": hash_pw(payload.new_password)},
            "$inc": {"token_version": 1},
        },
    )
    await audit_log("auth.password_change", user, request)
    return {"changed": True, "session_revoked": True}

@api.get("/auth/users")
async def list_users(user: dict = Depends(require_admin)):
    docs = await db.users.find({}, {"_id": 0, "password_hash": 0, "token_version": 0}).to_list(1000)
    return docs

@api.post("/auth/users")
async def create_user(payload: UserCreate, request: Request, user: dict = Depends(require_admin)):
    if not payload.name.strip():
        raise HTTPException(400, "Informe o nome do usuário")
    payload.name = payload.name.strip()
    validate_new_password(payload.password)
    if payload.role not in ("admin", "vendedor", "visualizador"):
        raise HTTPException(400, "Perfil inválido")
    if payload.vendor_id:
        if payload.role != "vendedor":
            raise HTTPException(400, "Somente usuários vendedores podem ser vinculados a um vendedor")
        if not await db.vendors.find_one({"id": payload.vendor_id}):
            raise HTTPException(400, "Vendedor não encontrado")
        if await db.users.find_one({"vendor_id": payload.vendor_id, "role": "vendedor"}):
            raise HTTPException(400, "Este vendedor já está vinculado a outro usuário")
    existing = await db.users.find_one({"email": payload.email.lower()})
    if existing:
        raise HTTPException(400, "Email já cadastrado")
    doc = {
        "id": new_id(),
        "email": payload.email.lower(),
        "name": payload.name,
        "role": payload.role,
        "vendor_id": (payload.vendor_id or None) if payload.role == "vendedor" else None,
        "pending": payload.role == "visualizador",
        "password_hash": hash_pw(payload.password),
        "token_version": 0,
        "created_at": now_iso(),
    }
    await db.users.insert_one(doc)
    await audit_log("auth.user_create", user, request, {"target_user_id": doc["id"], "role": doc["role"]})
    doc.pop("_id", None)
    doc.pop("password_hash", None)
    doc.pop("token_version", None)
    return doc

@api.put("/auth/users/{uid}")
async def update_user(uid: str, payload: dict, request: Request, user: dict = Depends(require_admin)):
    upd = {k: v for k, v in payload.items() if k in ("name", "role", "email", "vendor_id")}
    if "role" in upd and upd["role"] not in ("admin", "vendedor", "visualizador"):
        raise HTTPException(400, "Perfil inválido")
    target_user = await db.users.find_one({"id": uid}, {"_id": 0, "role": 1, "email": 1})
    if not target_user:
        raise HTTPException(404, "Usuário não encontrado")
    target_role = upd.get("role", target_user.get("role"))
    if "vendor_id" in upd and upd["vendor_id"]:
        if target_role != "vendedor":
            raise HTTPException(400, "Somente usuários vendedores podem ser vinculados a um vendedor")
        if not await db.vendors.find_one({"id": upd["vendor_id"]}):
            raise HTTPException(400, "Vendedor não encontrado")
        if await db.users.find_one({"vendor_id": upd["vendor_id"], "role": "vendedor", "id": {"$ne": uid}}):
            raise HTTPException(400, "Este vendedor já está vinculado a outro usuário")
    if "email" in upd:
        upd["email"] = str(upd["email"]).strip().lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", upd["email"]):
            raise HTTPException(400, "Informe um e-mail válido")
        duplicate = await db.users.find_one({"email": upd["email"], "id": {"$ne": uid}})
        if duplicate:
            raise HTTPException(400, "E-mail já cadastrado")
    if "role" in upd:
        if uid == user["id"] and upd["role"] != "admin":
            raise HTTPException(400, "Você não pode remover o próprio acesso de administrador")
        if target_user.get("role") == "admin" and upd["role"] != "admin":
            if await db.users.count_documents({"role": "admin"}) <= 1:
                raise HTTPException(400, "É necessário manter pelo menos um administrador")
        upd["pending"] = upd["role"] == "visualizador"
        if upd["role"] != "vendedor":
            upd["vendor_id"] = None
    # Só derruba as sessões do usuário se algo sensível mudou de verdade;
    # a tela sempre envia e-mail/perfil, mesmo sem alteração.
    revoke_sessions = (
        bool(payload.get("password"))
        or upd.get("role", target_user.get("role")) != target_user.get("role")
        or upd.get("email", target_user.get("email")) != target_user.get("email")
    )
    if payload.get("password"):
        validate_new_password(payload["password"])
        upd["password_hash"] = hash_pw(payload["password"])
    update = {"$set": upd}
    if revoke_sessions:
        update["$inc"] = {"token_version": 1}
    result = await db.users.update_one({"id": uid}, update)
    if result.matched_count == 0:
        raise HTTPException(404, "Usuário não encontrado")
    await audit_log(
        "auth.user_update",
        user,
        request,
        {"target_user_id": uid, "changed_fields": sorted(upd.keys())},
    )
    doc = await db.users.find_one(
        {"id": uid}, {"_id": 0, "password_hash": 0, "token_version": 0}
    )
    return doc

@api.delete("/auth/users/{uid}")
async def delete_user(uid: str, request: Request, user: dict = Depends(require_admin)):
    if uid == user["id"]:
        raise HTTPException(400, "Não pode se auto-excluir")
    target_user = await db.users.find_one({"id": uid}, {"_id": 0, "role": 1})
    if target_user and target_user.get("role") == "admin":
        if await db.users.count_documents({"role": "admin"}) <= 1:
            raise HTTPException(400, "É necessário manter pelo menos um administrador")
    result = await db.users.delete_one({"id": uid})
    if result.deleted_count:
        await db.push_subscriptions.delete_many({"user_id": uid})
        await db.custom_notices.delete_many({"owner_id": uid})
        await audit_log("auth.user_delete", user, request, {"target_user_id": uid})
    return {"deleted": result.deleted_count}

# ---------- Mount generic CRUDs ----------
_nominatim_lock = threading.Lock()
_nominatim_last_request = 0.0

def _format_cep(cep: str) -> str:
    digits = "".join(character for character in str(cep or "") if character.isdigit())
    return f"{digits[:5]}-{digits[5:]}" if len(digits) == 8 else digits

@lru_cache(maxsize=512)
def _geocode_query(params_json: str):
    """Consulta o Nominatim (estruturada ou texto livre).

    Retorna (lat, lon, display_name) ou None quando nada é localizado.
    Erros de rede/serviço viram HTTPException 503/502.
    """
    global _nominatim_last_request
    params = json.loads(params_json)
    with _nominatim_lock:
        wait = 1.0 - (time.monotonic() - _nominatim_last_request)
        if wait > 0:
            time.sleep(wait)
        try:
            response = requests.get(
                "https://nominatim.openstreetmap.org/search",
                params={**params, "format": "jsonv2", "limit": 1, "countrycodes": "br"},
                headers={"User-Agent": "LokalMilitar/1.0 (customer address distance lookup)"},
                timeout=10,
            )
            _nominatim_last_request = time.monotonic()
            response.raise_for_status()
            results = response.json()
        except RequestException as error:
            _nominatim_last_request = time.monotonic()
            raise HTTPException(503, "Serviço de localização indisponível") from error
        except ValueError as error:
            raise HTTPException(502, "Resposta inválida do serviço de localização") from error
    if not results:
        return None
    try:
        return (
            float(results[0]["lat"]),
            float(results[0]["lon"]),
            str(results[0].get("display_name") or ""),
        )
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(502, "Coordenadas inválidas no serviço de localização") from error

def _geocode_address(address: str):
    result = _geocode_query(json.dumps({"q": address}, sort_keys=True))
    if result is None:
        raise HTTPException(404, "Não foi possível localizar este endereço")
    return result[0], result[1]

def _parse_address_parts(address: str, parts: dict = None):
    """Completa logradouro/número/bairro/cidade/UF a partir do texto salvo.

    Ao editar um cadastro existente a tela pode não ter as partes do ViaCEP;
    sem elas só sobrava a consulta de texto livre com CEP, que o Nominatim
    frequentemente não resolve para ruas brasileiras.
    """
    merged = dict(parts or {})
    segments = [segment.strip() for segment in str(address or "").split(",")]
    segments = [segment for segment in segments if segment and not re.match(r"(?i)cep\b", segment)]
    city_state = None
    for segment in segments:
        match = re.match(r"(.+?)\s*-\s*([A-Za-z]{2})$", segment)
        if match:
            city_state = (match.group(1).strip(), match.group(2).upper())
    if city_state:
        merged.setdefault("localidade", city_state[0])
        merged.setdefault("uf", city_state[1])
        segments = [segment for segment in segments if not re.match(r".+?\s*-\s*[A-Za-z]{2}$", segment)]
    if segments and not merged.get("logradouro"):
        merged["logradouro"] = segments[0]
        segments = segments[1:]
    elif segments:
        segments = segments[1:]
    for segment in segments:
        if not merged.get("address_number") and re.fullmatch(r"\d+[A-Za-z]?", segment):
            merged["address_number"] = segment
        elif not merged.get("bairro"):
            merged["bairro"] = segment
    return merged

# (consulta, precisão, rótulo para a tela)
def _destination_geocode_attempts(address: str, cep: str, parts: dict = None):
    """Consultas de reserva, da mais precisa para a mais genérica.

    Degrada rua+número+CEP -> rua+cidade -> rua+bairro -> CEP -> bairro ->
    cidade, informando a precisão alcançada em vez de erro seco.
    """
    parts = _parse_address_parts(address, parts)
    attempts = []
    street = (parts.get("logradouro") or "").strip()
    number = str(parts.get("address_number") or "").strip()
    neighborhood = (parts.get("bairro") or "").strip()
    city = (parts.get("localidade") or "").strip()
    state = (parts.get("uf") or "").strip()
    if street and city:
        structured = {
            "street": f"{number} {street}".strip(),
            "city": city,
            "postalcode": _format_cep(cep),
            "country": "Brasil",
        }
        if state:
            structured["state"] = state
        attempts.append((structured, "exact" if number else "street",
                         "endereço completo" if number else "rua"))
        attempts.append(({"street": street, "city": city, "country": "Brasil",
                          **({"state": state} if state else {})},
                         "street", "rua (sem o número)"))
    if street and city:
        attempts.append(({"q": ", ".join(
            part for part in (street, neighborhood, city, state, "Brasil") if part
        )}, "street", "rua (sem o número)"))
        attempts.append(({"q": ", ".join(
            part for part in (street, city, state, "Brasil") if part
        )}, "street", "rua (sem o número)"))
    attempts.append(({"q": _build_destination_geocoding_address(address, cep)},
                     "exact", "endereço completo"))
    attempts.append(({"postalcode": _format_cep(cep), "country": "Brasil"},
                     "cep", "CEP (aproximado)"))
    if neighborhood and city:
        attempts.append(({"q": ", ".join(
            part for part in (neighborhood, city, state, "Brasil") if part
        )}, "neighborhood", "bairro (aproximado)"))
    if city:
        attempts.append(({"q": ", ".join(
            part for part in (city, state, "Brasil") if part
        )}, "city", "cidade (aproximado)"))
    seen = set()
    unique = []
    for attempt, precision, label in attempts:
        key = json.dumps(attempt, sort_keys=True)
        if key not in seen:
            seen.add(key)
            unique.append((attempt, precision, label))
    return unique

def _geocode_destination(address: str, cep: str, parts: dict = None):
    for attempt, precision, label in _destination_geocode_attempts(address, cep, parts):
        result = _geocode_query(json.dumps(attempt, sort_keys=True))
        if result is not None:
            return (*result, precision, label)
    raise HTTPException(404, "Não foi possível localizar este endereço")

def _build_destination_geocoding_address(address: str, cep: str) -> str:
    cep_pattern = "".join(f"{digit}-?" for digit in cep)
    address_without_cep = re.sub(
        rf"\bCEP\s*[:\-]?\s*{cep_pattern}\b",
        "",
        address,
        flags=re.IGNORECASE,
    )
    address_without_cep = re.sub(r"\s*,\s*", ", ", address_without_cep).strip(" ,")
    return ", ".join(
        part for part in (address_without_cep, f"CEP {_format_cep(cep)}", "Brasil") if part
    )

def _build_depot_geocoding_address(depot_address: str = None) -> str:
    address = (depot_address or "").strip() or DEFAULT_DEPOT_ADDRESS
    if "brasil" in address.lower():
        return address
    if "rio de janeiro" in address.lower():
        return f"{address}, Brasil"
    return f"{address}, Rio de Janeiro, RJ, Brasil"

async def _depot_address() -> str:
    """Origem do cálculo: endereço da Empresa nas Configurações.

    Cai para a constante histórica quando o campo está vazio.
    """
    try:
        settings = await db.settings.find_one({"id": "singleton"}, {"_id": 0, "address": 1})
    except Exception:
        settings = None
    address = str((settings or {}).get("address") or "").strip()
    return address or DEFAULT_DEPOT_ADDRESS

def _depot_geocode_attempts(depot_address: str):
    """Consultas para localizar o depósito, da estruturada à genérica.

    O texto livre com complemento ("LOJA H") e CEP sem hífen volta vazio do
    Nominatim para o endereço do depósito — foi o que derrubava o cálculo de
    distância de qualquer cliente/fornecedor com o erro genérico de endereço.
    A consulta estruturada rua+cidade localiza normalmente.
    """
    attempts = []
    for candidate in dict.fromkeys(
        [depot_address, DEFAULT_DEPOT_ADDRESS, LEGACY_DEFAULT_DEPOT_ADDRESS]
    ):
        if not candidate:
            continue
        cep_match = re.search(r"(\d{5})-?(\d{3})", candidate)
        cep = f"{cep_match.group(1)}{cep_match.group(2)}" if cep_match else ""
        simplified = re.sub(r",?\s*LOJA\s+\w+", "", candidate, flags=re.IGNORECASE)
        simplified = re.sub(r",?\s*CEP\s*[\d-]+", "", simplified, flags=re.IGNORECASE).strip(" ,")
        parts = _parse_address_parts(simplified, {})
        parts.setdefault("localidade", "Rio de Janeiro")
        parts.setdefault("uf", "RJ")
        # O primeiro segmento pode já trazer rua + número juntos.
        attempts.extend(_destination_geocode_attempts(simplified, cep, parts))
        attempts.append(({"q": _build_depot_geocoding_address(candidate)},
                         "exact", "endereço completo"))
    seen = set()
    unique = []
    for attempt, precision, label in attempts:
        key = json.dumps(attempt, sort_keys=True)
        if key not in seen:
            seen.add(key)
            unique.append((attempt, precision, label))
    return unique

def _geocode_depot(depot_address: str):
    for attempt, _precision, _label in _depot_geocode_attempts(depot_address):
        result = _geocode_query(json.dumps(attempt, sort_keys=True))
        if result is not None:
            return result
    raise HTTPException(404, "Não foi possível localizar o endereço do depósito")

async def _geocode_for_distance(address: str, description: str):
    try:
        return await asyncio.to_thread(_geocode_address, address)
    except HTTPException as error:
        if error.status_code != 404:
            raise
        raise HTTPException(
            404,
            f"Não foi possível localizar {description}. Confira o endereço e o CEP.",
        ) from error

def _osrm_request(service: str, coordinates, params: dict):
    joined = ";".join(f"{lon},{lat}" for lat, lon in coordinates)
    try:
        response = requests.get(
            f"https://router.project-osrm.org/{service}/v1/driving/{joined}",
            params=params,
            timeout=20,
        )
        response.raise_for_status()
        return response.json()
    except RequestException as error:
        raise HTTPException(503, "Serviço de cálculo de rotas indisponível") from error
    except ValueError as error:
        raise HTTPException(502, "Resposta inválida ao calcular a rota") from error

def _osrm_route_legs_km(coordinates):
    """Distância de cada trecho (km) na ordem dada, via OSRM route."""
    data = _osrm_request("route", coordinates, {"overview": "false", "steps": "false"})
    routes = data.get("routes", [])
    if data.get("code") != "Ok" or not routes:
        raise HTTPException(404, "Não foi possível calcular uma rota para este endereço")
    try:
        legs = [float(leg["distance"]) / 1000 for leg in routes[0]["legs"]]
    except (KeyError, TypeError, ValueError) as error:
        raise HTTPException(502, "Distância inválida na resposta do serviço de rotas") from error
    if len(legs) != len(coordinates) - 1 or any(
        not math.isfinite(leg) or leg < 0 for leg in legs
    ):
        raise HTTPException(502, "Distância inválida na resposta do serviço de rotas")
    return legs

async def _trip_circuit_km(resolved_destinations):
    """Circuito real depósito → destinos (na ordem) → depósito.

    Retorna None (para cair na soma ida-e-volta cadastrada) quando algum
    destino não tem endereço/CEP localizável ou o serviço de rotas falha:
    salvar a viagem não pode depender do OSRM público.
    """
    try:
        depot = await asyncio.to_thread(_geocode_depot, await _depot_address())
        coordinates = [(depot[0], depot[1])]
        for stop in resolved_destinations:
            cep = "".join(c for c in str(stop.get("cep") or "") if c.isdigit())
            if len(cep) != 8 or not stop.get("address"):
                return None
            located = await asyncio.to_thread(
                _geocode_destination, stop["address"], cep, {}
            )
            coordinates.append((located[0], located[1]))
        coordinates.append(coordinates[0])
        legs = await asyncio.to_thread(_osrm_route_legs_km, coordinates)
        return sum(legs)
    except HTTPException:
        return None

def _nearest_neighbor_order(matrix):
    """Ordem das paradas (índices 1..n) por vizinho mais próximo + 2-opt.

    matrix[i][j] = km de i para j; índice 0 é o depósito (início e fim).
    """
    remaining = set(range(1, len(matrix)))
    order = []
    current = 0
    while remaining:
        nxt = min(remaining, key=lambda node: matrix[current][node])
        order.append(nxt)
        remaining.remove(nxt)
        current = nxt
    def total(candidate):
        path = [0, *candidate, 0]
        return sum(matrix[path[i]][path[i + 1]] for i in range(len(path) - 1))
    improved = True
    while improved:
        improved = False
        for i in range(len(order) - 1):
            for j in range(i + 1, len(order)):
                candidate = order[:i] + list(reversed(order[i:j + 1])) + order[j + 1:]
                if total(candidate) < total(order) - 1e-9:
                    order = candidate
                    improved = True
    return order

def _order_from_trip_waypoints(waypoints, stop_count: int):
    """Índices das paradas (1..n) na ordem otimizada do OSRM trip.

    waypoints[0] é o depósito; cada waypoint traz waypoint_index, a posição
    dele na rota otimizada.
    """
    indexed = []
    for position, waypoint in enumerate(waypoints[1:stop_count + 1], start=1):
        try:
            indexed.append((int(waypoint["waypoint_index"]), position))
        except (KeyError, TypeError, ValueError):
            return None
    if sorted(position for _, position in indexed) != list(range(1, stop_count + 1)):
        return None
    return [position for _, position in sorted(indexed)]

@api.get("/customers/cep/{cep}")
async def lookup_customer_cep(cep: str, user: dict = Depends(get_current_user)):
    normalized_cep = "".join(character for character in cep if character.isdigit())
    if len(normalized_cep) != 8:
        raise HTTPException(400, "Informe um CEP válido com 8 dígitos")
    try:
        response = await asyncio.to_thread(
            requests.get, f"https://viacep.com.br/ws/{normalized_cep}/json/", timeout=8
        )
        response.raise_for_status()
        data = response.json()
    except RequestException as error:
        raise HTTPException(503, "Não foi possível consultar o CEP agora") from error
    except ValueError as error:
        raise HTTPException(502, "Resposta inválida ao consultar o CEP") from error
    if data.get("erro"):
        raise HTTPException(404, "CEP não encontrado")
    return {
        "cep": normalized_cep,
        "logradouro": data.get("logradouro", ""),
        "bairro": data.get("bairro", ""),
        "localidade": data.get("localidade", ""),
        "uf": data.get("uf", ""),
    }

@api.post("/customers/distance")
async def calculate_customer_distance(payload: CustomerDistanceInput, user: dict = Depends(get_current_user)):
    cep = "".join(character for character in payload.cep if character.isdigit())
    if len(cep) != 8:
        raise HTTPException(400, "Informe um CEP válido com 8 dígitos")
    parts = {
        "logradouro": payload.logradouro,
        "bairro": payload.bairro,
        "localidade": payload.localidade,
        "uf": payload.uf,
        "address_number": payload.address_number,
    }
    depot_address = await _depot_address()
    origin, destination = await asyncio.gather(
        asyncio.to_thread(_geocode_depot, depot_address),
        asyncio.to_thread(_geocode_destination, payload.address, cep, parts),
        return_exceptions=True,
    )
    # Erro do depósito não pode se disfarçar de erro no endereço do cliente.
    if isinstance(origin, HTTPException) and origin.status_code == 404:
        raise HTTPException(
            404,
            "Não foi possível localizar o endereço do depósito. "
            "Confira o endereço da Empresa em Configurações.",
        ) from origin
    if isinstance(destination, HTTPException) and destination.status_code == 404:
        raise HTTPException(
            404,
            "Não foi possível localizar o endereço informado. Confira o endereço e o CEP.",
        ) from destination
    for result in (origin, destination):
        if isinstance(result, BaseException):
            raise result
    # Ida e volta de verdade numa chamada: depósito → destino → depósito.
    legs = await asyncio.to_thread(
        _osrm_route_legs_km,
        [(origin[0], origin[1]), (destination[0], destination[1]), (origin[0], origin[1])],
    )
    return {
        # distance_km segue sendo a ida (compatível com o cadastro atual).
        "distance_km": round(legs[0], 2),
        "one_way_km": round(legs[0], 2),
        "return_km": round(legs[1], 2),
        "round_trip_km": round(legs[0] + legs[1], 2),
        "located_address": destination[2],
        "location_precision": destination[3] if len(destination) > 3 else "exact",
        "location_precision_label": destination[4] if len(destination) > 4 else "endereço completo",
    }

def _address_complement(customer):
    """Complemento de moradia só para exibição na entrega (não geocodifica)."""
    if not customer:
        return ""
    if customer.get("housing_type") == "APARTAMENTO":
        parts = [
            f"Bloco {customer['address_block']}" if customer.get("address_block") else "",
            f"Apto {customer['address_apartment']}" if customer.get("address_apartment") else "",
        ]
        parts = [part for part in parts if part]
        return "Apartamento" + (f" · {' · '.join(parts)}" if parts else "")
    if customer.get("housing_type") == "CASA":
        return "Casa"
    return ""


@api.post("/orders/delivery-route")
async def suggest_delivery_route(payload: DeliveryRouteInput, user: dict = Depends(get_current_user)):
    """Ordem sugerida das entregas do dia: depósito → paradas → depósito.

    Não altera nenhum pedido; só ordena. Pedidos sem endereço localizável
    voltam em `unlocated`, sem quebrar a sugestão dos demais.
    """
    order_ids = list(dict.fromkeys(payload.order_ids))[:50]
    if not order_ids:
        raise HTTPException(400, "Informe os pedidos de entrega")
    orders = await db.orders.find({"id": {"$in": order_ids}}, {"_id": 0}).to_list(50)
    orders_by_id = {order["id"]: order for order in orders}
    # Agrupa pedidos do mesmo cliente/endereço numa parada só.
    groups = {}
    unlocated = []
    for order_id in order_ids:
        order = orders_by_id.get(order_id)
        if not order:
            unlocated.append({"order_id": order_id, "order_number": None,
                              "customer_name": "", "reason": "Pedido não encontrado"})
            continue
        customer = None
        if order.get("customer_id"):
            customer = await db.customers.find_one({"id": order["customer_id"]}, {"_id": 0})
        address = (customer or {}).get("address") or ""
        cep = "".join(c for c in str((customer or {}).get("cep") or "") if c.isdigit())
        name = order.get("customer_name") or (customer or {}).get("name") or "Cliente"
        if not address or len(cep) != 8:
            unlocated.append({
                "order_id": order_id,
                "order_number": order.get("number"),
                "customer_name": name,
                "reason": "Cliente sem endereço/CEP cadastrado",
            })
            continue
        key = order.get("customer_id") or f"{address}|{cep}"
        complement = _address_complement(customer)
        group = groups.setdefault(key, {
            "customer_name": name, "address": address, "cep": cep, "orders": [],
            "display_address": " · ".join(part for part in (address, complement) if part),
        })
        group["orders"].append({"order_id": order_id, "order_number": order.get("number")})
    stops = list(groups.values())
    if not stops:
        return {"stops": [], "total_km": 0, "return_leg_km": 0, "unlocated": unlocated}
    depot = await asyncio.to_thread(_geocode_depot, await _depot_address())
    coordinates = [(depot[0], depot[1])]
    located_stops = []
    for stop in stops:
        try:
            located = await asyncio.to_thread(
                _geocode_destination, stop["address"], stop["cep"], {}
            )
        except HTTPException:
            for item in stop["orders"]:
                unlocated.append({
                    **item, "customer_name": stop["customer_name"],
                    "reason": "Endereço não localizado no mapa",
                })
            continue
        located_stops.append({**stop, "located_address": located[2]})
        coordinates.append((located[0], located[1]))
    if not located_stops:
        return {"stops": [], "total_km": 0, "return_leg_km": 0, "unlocated": unlocated}
    order = None
    legs = None
    if len(located_stops) == 1:
        order = [1]
    else:
        try:
            trip = await asyncio.to_thread(
                _osrm_request, "trip", coordinates,
                {"source": "first", "destination": "first", "roundtrip": "true",
                 "overview": "false", "steps": "false"},
            )
            if trip.get("code") == "Ok" and trip.get("trips"):
                order = _order_from_trip_waypoints(
                    trip.get("waypoints") or [], len(located_stops)
                )
                if order is not None:
                    legs = [float(leg["distance"]) / 1000 for leg in trip["trips"][0]["legs"]]
        except (HTTPException, KeyError, TypeError, ValueError):
            order, legs = None, None
    if order is None:
        # Reserva: matriz de distâncias do OSRM + vizinho mais próximo/2-opt.
        table = await asyncio.to_thread(
            _osrm_request, "table", coordinates, {"annotations": "distance"}
        )
        if table.get("code") != "Ok" or not table.get("distances"):
            raise HTTPException(404, "Não foi possível calcular a rota das entregas")
        matrix = [[float(value or 0) / 1000 for value in row] for row in table["distances"]]
        order = _nearest_neighbor_order(matrix)
        path = [0, *order, 0]
        legs = [matrix[path[i]][path[i + 1]] for i in range(len(path) - 1)]
    if legs is None or len(legs) != len(order) + 1:
        path_coordinates = [coordinates[0]] + [coordinates[i] for i in order] + [coordinates[0]]
        legs = await asyncio.to_thread(_osrm_route_legs_km, path_coordinates)
    result_stops = []
    cumulative = 0.0
    for position, stop_index in enumerate(order, start=1):
        stop = located_stops[stop_index - 1]
        cumulative += legs[position - 1]
        result_stops.append({
            "position": position,
            "customer_name": stop["customer_name"],
            "address": stop.get("display_address") or stop["address"],
            "located_address": stop["located_address"],
            "orders": stop["orders"],
            "leg_km": round(legs[position - 1], 2),
            "cumulative_km": round(cumulative, 2),
        })
    return {
        "stops": result_stops,
        "return_leg_km": round(legs[-1], 2),
        "total_km": round(sum(legs), 2),
        "unlocated": unlocated,
    }

api.include_router(make_crud("categories", Category))
api.include_router(make_crud("size_grids", SizeGrid))
api.include_router(make_crud("suppliers", Supplier))
api.include_router(make_crud("customers", Customer))
api.include_router(make_crud("vehicles", Vehicle))
api.include_router(make_crud("vehicles", Vehicle, route_name="auto"))
api.include_router(make_crud("expenses", Expense))
api.include_router(make_crud("vendors", Vendor))

@api.get("/finance/payments")
async def list_financial_payments(user: dict = Depends(require_admin)):
    expense_projection = {
        "_id": 0,
        "id": 1,
        "type": 1,
        "description": 1,
        "date": 1,
        "amount": 1,
        "fuel_cost": 1,
        "toll_cost": 1,
        "daily_allowance": 1,
        "paid": 1,
        "paid_at": 1,
        "payment_cycle_id": 1,
        "payment_cycle_status": 1,
        "vehicle_name": 1,
        "vehicle_model": 1,
        "plate": 1,
        "route": 1,
        "supplier_id": 1,
    }
    expenses = await db.expenses.find(
        {"$or": [
            {"type": {"$ne": "VIAGEM"}},
            {"order_id": {"$exists": False}},
            {"order_id": None},
            {"order_id": ""},
        ]},
        expense_projection,
    ).sort("date", -1).to_list(None)
    commissions = await db.commissions.find(
        {},
        {
            "_id": 0,
            "id": 1,
            "order_number": 1,
            "vendor_name": 1,
            "amount": 1,
            "paid": 1,
            "paid_at": 1,
            "payment_cycle_id": 1,
            "payment_cycle_status": 1,
            "created_at": 1,
        },
    ).sort("created_at", -1).to_list(None)

    payments = [
        {
            "id": expense["id"],
            "source": "expense",
            "type": expense.get("type") or "INSUMO",
            "date": expense.get("date") or "",
            "description": expense.get("description") or "",
            "amount": money(sum(float(expense.get(field) or 0) for field in (
                "amount", "fuel_cost", "toll_cost", "daily_allowance"
            ))),
            "daily_allowance": float(expense.get("daily_allowance") or 0),
            "paid": bool(expense.get("paid", False)),
            "paid_at": expense.get("paid_at"),
            "payment_cycle_id": expense.get("payment_cycle_id"),
            "payment_cycle_status": expense.get("payment_cycle_status"),
            "third_party": expense.get("vehicle_name")
            or expense.get("supplier_id")
            or "",
            "details": " · ".join(
                value for value in (
                    expense.get("vehicle_model"),
                    expense.get("plate"),
                    expense.get("route"),
                ) if value
            ),
        }
        for expense in expenses
    ]
    payments.extend(
        {
            "id": commission["id"],
            "source": "commission",
            "type": "COMISSAO",
            "date": commission.get("created_at") or "",
            "description": f"Comissão do pedido #{commission.get('order_number', '')}",
            "amount": float(commission.get("amount") or 0),
            "paid": bool(commission.get("paid", False)),
            "paid_at": commission.get("paid_at"),
            "payment_cycle_id": commission.get("payment_cycle_id"),
            "payment_cycle_status": commission.get("payment_cycle_status"),
            "third_party": commission.get("vendor_name") or "",
            "details": "",
        }
        for commission in commissions
    )
    return sorted(payments, key=lambda payment: payment["date"], reverse=True)

@api.post("/finance/payments/status")
async def update_financial_payment_status(
    payload: PaymentStatusInput,
    request: Request,
    user: dict = Depends(require_admin),
):
    if not payload.expense_ids and not payload.commission_ids:
        raise HTTPException(400, "Selecione ao menos um pagamento")

    values = {"paid": payload.paid}
    update = {"$set": values}
    if payload.paid:
        values.update({"paid_at": now_iso(), "paid_by": user["id"]})
    else:
        update["$unset"] = {"paid_at": "", "paid_by": ""}

    updated = {"expenses": 0, "commissions": 0}
    if payload.expense_ids:
        result = await db.expenses.update_many(
            {
                "id": {"$in": payload.expense_ids},
                "payment_cycle_id": {"$exists": False},
            },
            update,
        )
        updated["expenses"] = result.matched_count
    if payload.commission_ids:
        result = await db.commissions.update_many(
            {
                "id": {"$in": payload.commission_ids},
                "payment_cycle_id": {"$exists": False},
            },
            update,
        )
        updated["commissions"] = result.matched_count
    await audit_log(
        "finance.payment_status",
        user,
        request,
        {"paid": payload.paid, "updated": updated},
    )
    return {"updated": updated}

@api.get("/finance/payment-cycles/active")
async def get_active_payment_cycle(user: dict = Depends(require_admin)):
    cycle = await db.payment_cycles.find_one(
        {"status": "awaiting_payment"},
        {"_id": 0},
    )
    return cycle

@api.post("/finance/payment-cycles/close")
async def close_pending_payment_cycle(
    payload: PaymentCycleCloseInput,
    user: dict = Depends(require_admin),
):
    active = await db.payment_cycles.find_one({"status": "awaiting_payment"})
    if active:
        raise HTTPException(409, "Já existe um fechamento aguardando confirmação de pagamento")

    expense_filter = {
        "paid": {"$ne": True},
        "payment_cycle_id": {"$exists": False},
    }
    if payload.expense_ids:
        expense_filter["id"] = {"$in": payload.expense_ids}
    else:
        expense_filter["$or"] = [
            {"type": {"$ne": "VIAGEM"}},
            {"order_id": {"$exists": False}},
            {"order_id": None},
            {"order_id": ""},
        ]

    expenses = await db.expenses.find(
        expense_filter,
        {"_id": 0, "id": 1, "amount": 1, "fuel_cost": 1, "toll_cost": 1, "daily_allowance": 1},
    ).to_list(None)
    commission_filter = {"paid": {"$ne": True}, "payment_cycle_id": {"$exists": False}}
    if payload.commission_ids:
        commission_filter["id"] = {"$in": payload.commission_ids}
    commissions = await db.commissions.find(
        commission_filter,
        {"_id": 0, "id": 1, "amount": 1},
    ).to_list(None)

    if not expenses and not commissions:
        raise HTTPException(400, "Não há saldos pendentes para fechar")

    expense_ids = [expense["id"] for expense in expenses]
    commission_ids = [commission["id"] for commission in commissions]
    total = round(sum(
        sum(float(expense.get(field) or 0) for field in ("amount", "fuel_cost", "toll_cost", "daily_allowance"))
        for expense in expenses
    ) + sum(float(commission.get("amount") or 0) for commission in commissions), 2)

    cycle = {
        "id": new_id(),
        "status": "awaiting_payment",
        "created_at": now_iso(),
        "created_by": user["id"],
        "expense_ids": expense_ids,
        "commission_ids": commission_ids,
        "expenses_count": len(expense_ids),
        "commissions_count": len(commission_ids),
        "total": total,
    }
    await db.payment_cycles.insert_one(cycle)

    await db.expenses.update_many(
        {"id": {"$in": expense_ids}},
        {"$set": {"payment_cycle_id": cycle["id"], "payment_cycle_status": "awaiting_payment"}},
    )
    await db.commissions.update_many(
        {"id": {"$in": commission_ids}},
        {"$set": {"payment_cycle_id": cycle["id"], "payment_cycle_status": "awaiting_payment"}},
    )
    cycle.pop("_id", None)
    return cycle

@api.post("/finance/payment-cycles/{cycle_id}/confirm")
async def confirm_pending_payment_cycle(cycle_id: str, user: dict = Depends(require_admin)):
    cycle = await db.payment_cycles.find_one({"id": cycle_id, "status": "awaiting_payment"})
    if not cycle:
        raise HTTPException(404, "Fechamento de pagamento não encontrado ou já concluído")

    confirmed_at = now_iso()
    expense_ids = cycle.get("expense_ids") or []
    commission_ids = cycle.get("commission_ids") or []
    if expense_ids:
        await db.expenses.update_many(
            {"id": {"$in": expense_ids}},
            {"$set": {
                "paid": True,
                "paid_at": confirmed_at,
                "paid_by": user["id"],
                "payment_cycle_status": "closed",
            }},
        )
    if commission_ids:
        await db.commissions.update_many(
            {"id": {"$in": commission_ids}},
            {"$set": {
                "paid": True,
                "paid_at": confirmed_at,
                "paid_by": user["id"],
                "payment_cycle_status": "closed",
            }},
        )

    await db.payment_cycles.update_one(
        {"id": cycle_id},
        {"$set": {"status": "closed", "closed_at": confirmed_at, "closed_by": user["id"]}},
    )
    return {"closed": True, "total": cycle.get("total", 0), "cycle_id": cycle_id}

@api.post("/finance/payment-cycles/{cycle_id}/cancel")
async def cancel_pending_payment_cycle(cycle_id: str, user: dict = Depends(require_admin)):
    cycle = await db.payment_cycles.find_one({"id": cycle_id, "status": "awaiting_payment"})
    if not cycle:
        raise HTTPException(404, "Fechamento de pagamento não encontrado")

    expense_ids = cycle.get("expense_ids") or []
    commission_ids = cycle.get("commission_ids") or []
    if expense_ids:
        await db.expenses.update_many(
            {"id": {"$in": expense_ids}},
            {"$unset": {"payment_cycle_id": "", "payment_cycle_status": ""}},
        )
    if commission_ids:
        await db.commissions.update_many(
            {"id": {"$in": commission_ids}},
            {"$unset": {"payment_cycle_id": "", "payment_cycle_status": ""}},
        )
    await db.payment_cycles.delete_one({"id": cycle_id})
    return {"cancelled": True}

@api.post("/expenses/{expense_id}/consume")
async def consume_supply(expense_id: str, payload: dict, user: dict = Depends(get_current_user)):
    quantity = float(payload.get("quantity") or 0)
    if quantity <= 0:
        raise HTTPException(400, "Informe uma quantidade maior que zero")
    expense = await db.expenses.find_one({"id": expense_id})
    if not expense or expense.get("type") != "INSUMO":
        raise HTTPException(404, "Insumo não encontrado")
    remaining = float(expense.get("remaining_quantity") or 0)
    if quantity > remaining:
        raise HTTPException(400, f"Quantidade indisponível. Restam {remaining:g} {expense.get('unit') or ''}".strip())
    result = await db.expenses.update_one(
        {"id": expense_id, "remaining_quantity": {"$gte": quantity}},
        {"$inc": {"remaining_quantity": -quantity},
         "$push": {"consumption_log": {"quantity": quantity, "date": now_iso(), "user_id": user["id"], "user_name": user.get("name")}}},
    )
    if result.matched_count == 0:
        raise HTTPException(409, "O saldo do insumo foi alterado. Atualize a página e tente novamente")
    return await db.expenses.find_one({"id": expense_id}, {"_id": 0})

# ---------- Products (custom to validate kit) ----------
@api.get("/products")
async def list_products(user: dict = Depends(get_current_user)):
    return await db.products.find({}, {"_id": 0}).to_list(5000)

@api.get("/products/{pid}")
async def get_product(pid: str, user: dict = Depends(get_current_user)):
    product = await db.products.find_one({"id": pid}, {"_id": 0})
    if not product:
        raise HTTPException(404, "Produto não encontrado")
    return product

def validate_product_photo_url(photo_url: Optional[str]) -> Optional[str]:
    if not photo_url:
        return photo_url
    if len(photo_url) > 2048:
        raise HTTPException(400, "O link da foto não pode exceder 2048 caracteres")
    try:
        parsed_url = urlsplit(photo_url)
        if (
            parsed_url.scheme not in {"http", "https"}
            or not parsed_url.hostname
            or parsed_url.username
            or parsed_url.password
        ):
            raise ValueError("Invalid image URL")
    except ValueError as error:
        raise HTTPException(400, "Informe um link público de imagem começando com http:// ou https://") from error
    return photo_url

def _clean_number(value):
    number = float(value)
    return int(number) if number.is_integer() else number

def _integer_quantity(value, label: str, *, minimum: int = 0) -> int:
    """Quantidade de estoque: inteiro obrigatório (aceita "3" e 3.0)."""
    if isinstance(value, bool) or value is None:
        raise HTTPException(400, f"{label} deve ser um número inteiro maior ou igual a {minimum}")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise HTTPException(400, f"{label} deve ser um número inteiro maior ou igual a {minimum}")
    if not math.isfinite(number) or number != int(number) or number < minimum:
        raise HTTPException(400, f"{label} deve ser um número inteiro maior ou igual a {minimum}")
    return int(number)

def _validate_size_grade(sizes, *, stock_required: bool = True) -> List[dict]:
    """Valida a grade: tamanho único (sem duplicar por caixa) e quantidades
    inteiras >= 0. O tamanho "" (legado, produto sem variação) é aceito."""
    if sizes is None:
        return []
    if not isinstance(sizes, list):
        raise HTTPException(400, "A grade de tamanhos é inválida")
    validated = []
    seen = set()
    for entry in sizes:
        if not isinstance(entry, dict) or "size" not in entry:
            raise HTTPException(400, "Cada tamanho da grade deve informar o tamanho")
        size = entry["size"]
        if not isinstance(size, str):
            raise HTTPException(400, "O tamanho deve ser um texto")
        size = size.strip()
        key = size.casefold()
        if key in seen:
            raise HTTPException(400, f"Tamanho duplicado na grade: {size or '(sem tamanho)'}")
        seen.add(key)
        item = {"size": size}
        if stock_required or "stock" in entry:
            item["stock"] = _integer_quantity(entry.get("stock", 0), f"O estoque do tamanho {size or '-'}")
        if "stock_min" in entry and entry["stock_min"] is not None:
            item["stock_min"] = _integer_quantity(
                entry["stock_min"], f"O estoque mínimo do tamanho {size or '-'}"
            )
        validated.append(item)
    return validated

async def _ensure_sku_available(sku: str, *, exclude_product_id: Optional[str] = None):
    """SKU único (sem diferenciar caixa). A checagem é na aplicação, sem
    índice único obrigatório: se já houver duplicados antigos em produção,
    o sistema continua subindo e só bloqueia cadastros/alterações novas."""
    normalized = str(sku or "").strip()
    if not normalized:
        raise HTTPException(400, "Informe o SKU do produto")
    query = {"sku": {"$regex": f"^{re.escape(normalized)}$", "$options": "i"}}
    if exclude_product_id:
        query["id"] = {"$ne": exclude_product_id}
    existing = await db.products.find_one(query, {"_id": 0, "id": 1, "name": 1})
    if existing:
        raise HTTPException(409, f"Já existe um produto com o SKU {normalized}: {existing.get('name')}")

@api.post("/products")
async def create_product(payload: dict, user: dict = Depends(get_current_user)):
    validate_product_photo_url(payload.get("photo_url"))
    payload = dict(payload)
    payload["sizes"] = [
        {**entry, "stock_min": entry.get("stock_min", 0)}
        for entry in _validate_size_grade(payload.get("sizes", []))
    ]
    await _ensure_sku_available(payload.get("sku"))
    obj = Product(**payload)
    doc = obj.model_dump()
    await db.products.insert_one(doc)
    # Estoque inicial entra no histórico como ENTRADA, com responsável e
    # saldo anterior/posterior, em vez de nascer sem rastro.
    try:
        for entry in doc.get("sizes", []):
            if entry.get("stock"):
                await _insert_movement(
                    doc, entry["size"], entry["stock"], "ENTRADA",
                    "Estoque inicial do cadastro do produto",
                    user=user, previous_quantity=0, quantity_after=entry["stock"],
                )
    except Exception:
        await db.products.delete_one({"id": doc["id"]})
        raise
    return strip_mongo(doc)

@api.put("/products/{pid}")
async def update_product(pid: str, payload: dict, user: dict = Depends(get_current_user)):
    existing = await db.products.find_one({"id": pid}, {"_id": 0})
    if not existing:
        raise HTTPException(404, "Produto não encontrado")
    allowed_fields = set(Product.model_fields) - {"id", "created_at"}
    payload = {key: value for key, value in payload.items() if key in allowed_fields}
    if "photo_url" in payload:
        validate_product_photo_url(payload["photo_url"])
    if "sku" in payload:
        new_sku = str(payload["sku"] or "").strip()
        # Manter o próprio SKU é sempre permitido, mesmo se houver um
        # duplicado antigo em produção; trocar para um SKU de outro
        # produto é bloqueado.
        if new_sku.casefold() != str(existing.get("sku") or "").strip().casefold():
            await _ensure_sku_available(new_sku, exclude_product_id=pid)
        payload["sku"] = new_sku
    if "sizes" in payload:
        # Editar o cadastro NUNCA altera saldo: a quantidade de cada tamanho
        # existente é preservada do banco, ignorando o que vier no payload
        # (a tela pode estar aberta há tempo, com saldo velho). Tamanho novo
        # nasce zerado e tamanho com saldo não pode ser removido; ajuste de
        # quantidade só por conferência ou entrada/saída manual, com
        # movimento registrado.
        requested = _validate_size_grade(payload["sizes"], stock_required=False)
        existing_by_key = {
            str(entry.get("size") or "").strip().casefold(): entry
            for entry in existing.get("sizes", [])
        }
        merged = []
        for entry in requested:
            current = existing_by_key.get(entry["size"].casefold())
            if current is not None:
                merged.append({
                    "size": current.get("size"),
                    "stock": current.get("stock", 0),
                    "stock_min": entry.get("stock_min", current.get("stock_min", 0)),
                })
            else:
                if entry.get("stock"):
                    raise HTTPException(
                        400,
                        f"O tamanho novo {entry['size'] or '-'} nasce com estoque zero; "
                        "registre a quantidade por Entrada de estoque",
                    )
                merged.append({
                    "size": entry["size"],
                    "stock": 0,
                    "stock_min": entry.get("stock_min", 0),
                })
        kept_keys = {str(entry["size"] or "").strip().casefold() for entry in merged}
        for entry in existing.get("sizes", []):
            key = str(entry.get("size") or "").strip().casefold()
            if key not in kept_keys and float(entry.get("stock", 0) or 0) != 0:
                raise HTTPException(
                    400,
                    f"Não é possível remover o tamanho {entry.get('size') or '-'} "
                    f"com estoque {_clean_number(entry.get('stock', 0))}; "
                    "zere o saldo pela conferência ou saída antes de remover",
                )
        payload["sizes"] = merged
    # Valida os demais campos (preço/custo/comissão >= 0 etc.) sem gravar
    # campos legados que o modelo não conhece.
    candidate = {**existing, **payload}
    Product(**{key: candidate[key] for key in Product.model_fields if key in candidate})
    result = await db.products.update_one(
        {"id": pid},
        {"$set": payload, "$unset": {"photo": ""}},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Produto não encontrado")
    return await db.products.find_one({"id": pid}, {"_id": 0})

@api.delete("/products/{pid}")
async def delete_product(pid: str, request: Request, user: dict = Depends(require_admin)):
    result = await db.products.delete_one({"id": pid})
    if result.deleted_count:
        await audit_log("record.delete", user, request, {"collection": "products", "item_id": pid})
    return {"deleted": result.deleted_count}

async def _change_stock(product_id: str, size: Optional[str], delta: float, prevent_negative: bool = False):
    """Ajusta o saldo de um tamanho e devolve (saldo_anterior, saldo_posterior).

    A leitura do saldo anterior é atômica com a atualização (find_one_and_update
    devolvendo o documento anterior), para o histórico registrar antes/depois
    corretos mesmo com operações concorrentes.
    """
    size_key = size if size is not None else "-"
    delta = _clean_number(delta)
    size_filter = {"size": size_key}
    if prevent_negative and delta < 0:
        size_filter["stock"] = {"$gte": -delta}
    size_query = (
        {"sizes": {"$elemMatch": size_filter}}
        if prevent_negative and delta < 0
        else {"sizes.size": size_key}
    )
    for _attempt in range(2):
        before_doc = await db.products.find_one_and_update(
            {"id": product_id, **size_query},
            {"$inc": {"sizes.$.stock": delta}},
            projection={"sizes": 1},
            return_document=ReturnDocument.BEFORE,
        )
        if before_doc is not None:
            entry = next(
                (item for item in before_doc.get("sizes", []) if item.get("size") == size_key),
                None,
            )
            before = float((entry or {}).get("stock", 0) or 0)
            return _clean_number(before), _clean_number(before + delta)
        if delta >= 0 or not prevent_negative:
            # Tamanho ainda não cadastrado: cria a variação já com o delta.
            created_doc = await db.products.find_one_and_update(
                {"id": product_id, "sizes.size": {"$ne": size_key}},
                {"$push": {"sizes": {"size": size_key, "stock": delta, "stock_min": 0}}},
                projection={"sizes": 1},
                return_document=ReturnDocument.BEFORE,
            )
            if created_doc is not None:
                return 0, delta
        # Outra operação pode ter criado o tamanho entre as duas tentativas.
    if prevent_negative and delta < 0:
        product = await db.products.find_one({"id": product_id}, {"_id": 0, "name": 1})
        if product:
            raise HTTPException(
                400,
                f"Estoque insuficiente de {product.get('name')} tamanho {size_key}",
            )
    raise HTTPException(409, f"Não foi possível atualizar o estoque do produto {product_id}")

async def _stock_of(product_id: str, size: Optional[str]) -> float:
    p = await db.products.find_one({"id": product_id})
    if not p:
        return 0
    size_key = size if size is not None else "-"
    for s in p.get("sizes", []):
        if s.get("size") == size_key:
            return float(s.get("stock", 0))
    return 0

def _movement_user_fields(user: Optional[dict]) -> dict:
    if not user:
        return {"created_by": None, "created_by_name": None}
    return {
        "created_by": user.get("id"),
        "created_by_name": user.get("name") or user.get("email") or user.get("id"),
    }

def _stock_movement_delta(movement: dict) -> float:
    if movement.get("stock_delta") is not None:
        return float(movement["stock_delta"])
    qty = abs(float(movement.get("qty", 0)))
    if movement.get("kind") in ("ENTRADA", "DESMONTAGEM_ENTRADA", "DESMONTAGEM_INV", "MONTAGEM_ENTRADA"):
        return qty
    return -qty

def _movement_stock_size(movement: dict):
    if movement.get("stock_size") is not None:
        return movement["stock_size"]
    return movement.get("size") or "-"

async def _insert_movement(
    prod: dict, size, delta, kind, reason, order_id=None, *,
    user: Optional[dict] = None, previous_quantity=None, quantity_after=None,
    nf=None, extra: Optional[dict] = None,
) -> dict:
    doc = {
        "id": new_id(),
        "product_id": prod["id"],
        "product_name": prod.get("name"),
        "sku": prod.get("sku"),
        "size": size,
        "stock_size": size if size is not None else "-",
        "qty": _clean_number(abs(float(delta))),
        "stock_delta": _clean_number(delta),
        "kind": kind,
        "reason": reason,
        "nf": nf,
        "order_id": order_id,
        "previous_quantity": previous_quantity,
        "quantity_after": quantity_after,
        "stock_applied": True,
        **_movement_user_fields(user),
        "created_at": now_iso(),
    }
    if extra:
        doc.update(extra)
    await db.stock_movements.insert_one(doc)
    return doc

async def _move_stock(
    prod: dict, size, delta, kind, reason, order_id=None, *,
    user: Optional[dict] = None, prevent_negative: bool = False,
    nf=None, extra: Optional[dict] = None,
) -> dict:
    """Altera o saldo e registra o movimento (usuário + antes/depois).

    Sem transação Mongo (o ambiente não garante): se gravar o movimento
    falhar depois de alterar o saldo, o saldo é compensado de volta.
    """
    before, after = await _change_stock(
        prod["id"], size, delta, prevent_negative=prevent_negative
    )
    try:
        return await _insert_movement(
            prod, size, delta, kind, reason, order_id,
            user=user, previous_quantity=before, quantity_after=after,
            nf=nf, extra=extra,
        )
    except Exception:
        await _change_stock(prod["id"], size, -delta)
        raise

async def _log_mov(prod: dict, size, qty, kind, reason, order_id=None, user=None):
    """Compatibilidade: registra movimento já aplicado sem saldo antes/depois."""
    delta = qty if kind in ("ENTRADA", "DESMONTAGEM_ENTRADA", "MONTAGEM_ENTRADA") else -qty
    return await _insert_movement(prod, size, delta, kind, reason, order_id, user=user)

def _active_movement_filter(extra: Optional[dict] = None) -> dict:
    """Movimentos com efeito vigente no saldo: exclui estornados e os
    próprios movimentos de ESTORNO (que já cancelam o original).

    `reversed_at` pode estar ausente (movimentos antigos/internos) ou
    explicitamente None (lançamento manual via modelo); os dois casos são
    movimento vigente.
    """
    query = {
        "$or": [
            {"reversed_at": {"$exists": False}},
            {"reversed_at": None},
        ],
        "kind": {"$ne": "ESTORNO"},
    }
    if extra:
        query.update(extra)
    return query

async def _reverse_movement(movement: dict, user: Optional[dict] = None, reason: Optional[str] = None):
    """Estorna um movimento sem apagá-lo: desfaz o efeito no saldo, grava um
    movimento ESTORNO vinculado e marca o original como estornado.

    Devolve o movimento de estorno, ou None se já estava estornado.
    O claim (reversal_started_at) evita estorno duplo concorrente.
    """
    if movement.get("kind") == "ESTORNO" or movement.get("reversed_at"):
        return None
    stale_before = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    claimed = await db.stock_movements.update_one(
        {
            "id": movement["id"],
            "$and": [
                {
                    "$or": [
                        {"reversed_at": {"$exists": False}},
                        {"reversed_at": None},
                    ]
                },
                {
                    "$or": [
                        {"reversal_started_at": {"$exists": False}},
                        {"reversal_started_at": None},
                        {"reversal_started_at": {"$lte": stale_before}},
                    ]
                },
            ],
        },
        {"$set": {"reversal_started_at": now_iso()}},
    )
    if not claimed.matched_count:
        current = await db.stock_movements.find_one({"id": movement["id"]}, {"_id": 0})
        if current and current.get("reversed_at"):
            return None
        raise HTTPException(409, "Esta movimentação já está sendo estornada; tente novamente")
    delta = _stock_movement_delta(movement)
    size = _movement_stock_size(movement)
    product = await db.products.find_one({"id": movement["product_id"]}, {"_id": 0}) or {
        "id": movement["product_id"],
        "name": movement.get("product_name"),
        "sku": movement.get("sku"),
    }
    before, after = await _change_stock(movement["product_id"], size, -delta)
    try:
        reversal = await _insert_movement(
            product, movement.get("size"), -delta, "ESTORNO",
            reason or f"Estorno de {movement.get('kind')} — {movement.get('reason') or 'movimentação de estoque'}",
            movement.get("order_id"),
            user=user, previous_quantity=before, quantity_after=after,
            nf=movement.get("nf"),
            extra={"reversal_of": movement["id"], "stock_size": size},
        )
    except Exception:
        await _change_stock(movement["product_id"], size, delta)
        await db.stock_movements.update_one(
            {"id": movement["id"]}, {"$unset": {"reversal_started_at": ""}}
        )
        raise
    await db.stock_movements.update_one(
        {"id": movement["id"]},
        {
            "$set": {
                "reversed_at": now_iso(),
                "reversed_by": (user or {}).get("id"),
                "reversed_by_name": (user or {}).get("name") or (user or {}).get("email"),
                "reversal_movement_id": reversal["id"],
            },
            "$unset": {"reversal_started_at": ""},
        },
    )
    return reversal

async def _desmontar(parent: dict, size, reason: str, order_id=None, prevent_negative: bool = False, user=None) -> List[str]:
    """Remove 1 parent unit of `size` and add 1 of each linked product of the same size."""
    await _move_stock(
        parent, size, -1, "DESMONTAGEM_SAIDA", reason, order_id,
        user=user, prevent_negative=prevent_negative,
    )
    names = []
    for cid in parent.get("linked_ids", []):
        child = await db.products.find_one({"id": cid}, {"_id": 0})
        if not child:
            continue
        await _move_stock(
            child, size, 1, "DESMONTAGEM_ENTRADA",
            f"Desmontagem de {parent.get('name')} {size}", order_id, user=user,
        )
        names.append(child.get("name"))
    return names

async def _montar(parent: dict, size, reason: str, user=None) -> List[str]:
    """Remove one of each linked component and add one assembled parent unit."""
    component_ids = parent.get("linked_ids") or []
    if not component_ids:
        raise HTTPException(400, "Produto sem vínculos para montagem")
    if len(component_ids) != len(set(component_ids)):
        raise HTTPException(400, "O produto possui componentes vinculados duplicados")

    components = []
    for component_id in component_ids:
        component = await db.products.find_one({"id": component_id}, {"_id": 0})
        if not component:
            raise HTTPException(400, f"Produto vinculado não encontrado: {component_id}")
        if not any(item.get("size") == size for item in component.get("sizes", [])):
            raise HTTPException(
                400,
                f"Tamanho {size} não cadastrado no componente {component.get('name')}",
            )
        available = await _stock_of(component_id, size)
        if available < 1:
            raise HTTPException(
                400,
                f"Estoque insuficiente de {component.get('name')} tamanho {size}",
            )
        components.append(component)

    if not any(item.get("size") == size for item in parent.get("sizes", [])):
        raise HTTPException(400, f"Tamanho {size} não cadastrado no produto {parent.get('name')}")

    for component in components:
        await _move_stock(
            component, size, -1, "MONTAGEM_SAIDA",
            f"Montagem de {parent.get('name')} {size}",
            user=user, prevent_negative=True,
        )
    await _move_stock(parent, size, 1, "MONTAGEM_ENTRADA", reason, user=user)
    return [component.get("name") for component in components]

async def _cover_shortage(prod: dict, size, qty: float, order: dict, log: List[str], user=None):
    """If stock is insufficient, disassemble linked parent products of the same size."""
    missing = qty - await _stock_of(prod["id"], size)
    if missing <= 0:
        return
    parents = await db.products.find({"linked_ids": prod["id"]}, {"_id": 0}).to_list(100)
    for parent in parents:
        while missing > 0 and await _stock_of(parent["id"], size) > 0:
            names = await _desmontar(
                parent,
                size,
                f"Desmontagem automática p/ pedido #{order.get('number')}",
                order["id"],
                prevent_negative=True,
                user=user,
            )
            log.append(f"{parent.get('name')} {size} desmontada → +1 {' / +1 '.join(names)}")
            missing -= 1
        if missing <= 0:
            break

# ---------- Idempotência de operações de estoque ----------
_STOCK_IDEMPOTENCY_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$")

def _normalize_stock_idempotency_key(value):
    if value is None or str(value).strip() == "":
        return None
    key = str(value).strip()
    if not _STOCK_IDEMPOTENCY_KEY_RE.match(key):
        raise HTTPException(422, "Chave de idempotência inválida")
    return key

def _idempotency_fingerprint(payload: dict) -> str:
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

async def _claim_stock_operation(user: dict, operation: str, key, fingerprint: str, total_qty: int = 1):
    """Reserva uma operação idempotente (conferência/montar/desmontar).

    Devolve None sem chave; o documento da operação quando ela já foi
    concluída (o chamador devolve o resultado guardado) ou quando esta
    chamada assumiu a execução (status in_progress, com completed_qty para
    retomar montar/desmontar de onde parou).
    """
    if not key:
        return None
    query = {"created_by": user["id"], "operation": operation, "idempotency_key": key}
    existing = await db.stock_operations.find_one(query)
    if existing is None:
        doc = {
            "id": new_id(),
            **query,
            "created_by_name": user.get("name") or user.get("email"),
            "fingerprint": fingerprint,
            "status": "in_progress",
            "total_qty": total_qty,
            "completed_qty": 0,
            "result": None,
            "started_at": now_iso(),
            "created_at": now_iso(),
        }
        try:
            await db.stock_operations.insert_one(doc)
            return doc
        except DuplicateKeyError:
            existing = await db.stock_operations.find_one(query)
            if existing is None:
                raise
    if existing.get("fingerprint") != fingerprint:
        raise HTTPException(409, "Chave de idempotência já usada com dados diferentes")
    if existing.get("status") == "completed":
        return existing
    stale_before = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    if existing.get("status") == "in_progress" and str(existing.get("started_at") or "") > stale_before:
        raise HTTPException(409, "Esta operação já está em andamento; aguarde e confira o estoque")
    claimed = await db.stock_operations.find_one_and_update(
        {"_id": existing["_id"], "status": existing.get("status"), "started_at": existing.get("started_at")},
        {"$set": {"status": "in_progress", "started_at": now_iso()}},
        return_document=ReturnDocument.AFTER,
    )
    if claimed is None:
        raise HTTPException(409, "Esta operação já está em andamento; aguarde e confira o estoque")
    return claimed

async def _complete_stock_operation(operation_doc, result: dict):
    if operation_doc:
        await db.stock_operations.update_one(
            {"id": operation_doc["id"]},
            {"$set": {"status": "completed", "result": result, "completed_at": now_iso()}},
        )

async def _fail_stock_operation(operation_doc):
    if operation_doc:
        await db.stock_operations.update_one(
            {"id": operation_doc["id"]},
            {"$set": {"status": "failed", "failed_at": now_iso()}},
        )

# ---------- Stock movements ----------
_MOVEMENT_INTERNAL_FIELDS = {
    "_id": 0,
    "idempotency_key": 0,
    "idempotency_fingerprint": 0,
    "applying_started_at": 0,
    "reversal_started_at": 0,
}

@api.get("/stock_movements")
async def list_stock(user: dict = Depends(get_current_user)):
    # Movimentos ainda não aplicados (lançamento manual interrompido) não
    # aparecem no histórico; registros antigos sem stock_applied aparecem.
    return await db.stock_movements.find(
        {"stock_applied": {"$ne": False}}, _MOVEMENT_INTERNAL_FIELDS
    ).sort("created_at", -1).to_list(5000)

@api.post("/stock_movements")
async def create_stock(
    payload: dict,
    user: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    payload = dict(payload)
    key = _normalize_stock_idempotency_key(
        idempotency_key or payload.pop("idempotency_key", None)
    )
    payload.pop("id", None)
    for internal_field in (
        "created_by",
        "created_by_name",
        "previous_quantity",
        "quantity_after",
        "stock_delta",
        "stock_size",
        "reversal_of",
        "reversed_at",
        "reversed_by",
        "reversed_by_name",
        "reversal_movement_id",
        "idempotency_fingerprint",
        "stock_applied",
        "created_at",
    ):
        payload.pop(internal_field, None)
    # O nome/SKU vêm do cadastro do produto abaixo; o cliente não precisa
    # (e não deve poder) informar um nome divergente no lançamento manual.
    payload["product_name"] = ""
    obj = StockMovement(**payload)
    doc = obj.model_dump()
    qty = _integer_quantity(doc["qty"], "A quantidade", minimum=1)
    doc["qty"] = qty
    if doc["kind"] not in ("ENTRADA", "SAIDA", "AVARIA"):
        raise HTTPException(400, "Tipo de movimentação inválido")
    if doc["order_id"]:
        raise HTTPException(400, "Movimentações de pedidos devem ser removidas pelo próprio pedido")
    product = await db.products.find_one({"id": doc["product_id"]}, {"_id": 0})
    if not product:
        raise HTTPException(404, "Produto não encontrado")
    if product.get("sizes") and not any(size.get("size") == doc.get("size") for size in product["sizes"]):
        raise HTTPException(400, "Tamanho não cadastrado para este produto")
    doc["product_name"] = product.get("name")
    doc["sku"] = product.get("sku")
    doc["stock_size"] = doc.get("size") if doc.get("size") is not None else "-"
    doc["stock_delta"] = qty if doc["kind"] == "ENTRADA" else -qty
    doc.update(_movement_user_fields(user))
    doc["idempotency_key"] = key
    doc["idempotency_fingerprint"] = _idempotency_fingerprint({
        "product_id": doc["product_id"], "size": doc.get("size"), "qty": qty,
        "kind": doc["kind"], "nf": doc.get("nf"), "reason": doc.get("reason"),
    }) if key else None
    doc["stock_applied"] = False
    doc["previous_quantity"] = None
    doc["quantity_after"] = None

    # Grava o movimento antes de mexer no saldo: o índice único
    # (usuário + chave) garante que um retry não duplique o lançamento.
    movement = None
    if key:
        movement = await db.stock_movements.find_one(
            {"created_by": user["id"], "idempotency_key": key}
        )
        if movement and movement.get("idempotency_fingerprint") != doc["idempotency_fingerprint"]:
            raise HTTPException(409, "Chave de idempotência já usada com dados diferentes")
    if movement is None:
        try:
            await db.stock_movements.insert_one(doc)
            movement = doc
        except DuplicateKeyError:
            movement = await db.stock_movements.find_one(
                {"created_by": user["id"], "idempotency_key": key}
            )
            if movement is None:
                raise
            if movement.get("idempotency_fingerprint") != doc["idempotency_fingerprint"]:
                raise HTTPException(409, "Chave de idempotência já usada com dados diferentes")
    if movement.get("stock_applied") is True:
        return {key_: value for key_, value in movement.items() if key_ not in _MOVEMENT_INTERNAL_FIELDS}

    stale_before = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    claimed = await db.stock_movements.update_one(
        {
            "id": movement["id"],
            "stock_applied": {"$ne": True},
            "$or": [
                {"applying_started_at": {"$exists": False}},
                {"applying_started_at": None},
                {"applying_started_at": {"$lte": stale_before}},
            ],
        },
        {"$set": {"applying_started_at": now_iso()}},
    )
    if not claimed.matched_count:
        raise HTTPException(409, "Este lançamento já está em andamento; aguarde e confira o estoque")
    try:
        before, after = await _change_stock(
            movement["product_id"], movement.get("size"),
            _stock_movement_delta(movement), prevent_negative=True,
        )
    except Exception:
        await db.stock_movements.update_one(
            {"id": movement["id"]}, {"$unset": {"applying_started_at": ""}}
        )
        raise
    await db.stock_movements.update_one(
        {"id": movement["id"]},
        {
            "$set": {
                "stock_applied": True,
                "previous_quantity": before,
                "quantity_after": after,
            },
            "$unset": {"applying_started_at": ""},
        },
    )
    saved = await db.stock_movements.find_one(
        {"id": movement["id"]}, _MOVEMENT_INTERNAL_FIELDS
    )
    _notify_occurrence(stock_entry_notification(saved or {}), actor_id=user["id"])
    return saved

@api.post("/stock_movements/reconcile")
async def reconcile_stock(
    payload: StockCountRequest,
    user: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    if not payload.items:
        raise HTTPException(400, "Informe ao menos uma quantidade para conferência")
    key = _normalize_stock_idempotency_key(idempotency_key or payload.idempotency_key)
    fingerprint = _idempotency_fingerprint({
        "items": sorted(
            ({"product_id": item.product_id, "size": item.size, "quantity": _clean_number(item.quantity)}
             for item in payload.items),
            key=lambda item: (item["product_id"], item["size"]),
        )
    })
    operation = await _claim_stock_operation(user, "reconcile", key, fingerprint)
    if operation and operation.get("status") == "completed":
        return operation.get("result") or {"updated": 0}

    try:
        seen_items = set()
        validated_items = []
        for item in payload.items:
            quantity = _integer_quantity(
                item.quantity, f"A quantidade contada do tamanho {item.size}"
            )
            item_key = (item.product_id, item.size)
            if item_key in seen_items:
                raise HTTPException(400, "O mesmo produto e tamanho foi informado mais de uma vez")
            seen_items.add(item_key)

            product = await db.products.find_one({"id": item.product_id}, {"_id": 0})
            if not product:
                raise HTTPException(404, f"Produto não encontrado: {item.product_id}")
            size = next((entry for entry in product.get("sizes", []) if entry.get("size") == item.size), None)
            if size is None:
                raise HTTPException(400, f"Tamanho {item.size} não cadastrado para {product.get('name')}")
            current_quantity = float(size.get("stock", 0))
            validated_items.append((item, product, current_quantity, quantity))

        applied_movements = []
        updated = 0
        for item, product, current_quantity, quantity in validated_items:
            difference = quantity - current_quantity
            if difference == 0:
                continue

            result = await db.products.update_one(
                {
                    "id": item.product_id,
                    "sizes": {"$elemMatch": {"size": item.size, "stock": current_quantity}},
                },
                {"$set": {"sizes.$.stock": quantity}},
            )
            if not result.matched_count:
                # Desfaz os ajustes já feitos com estornos registrados,
                # preservando qualquer movimentação concorrente legítima.
                for applied_movement in reversed(applied_movements):
                    await _reverse_movement(
                        applied_movement, user,
                        "Estorno de conferência interrompida por conflito",
                    )
                raise HTTPException(
                    409,
                    f"O estoque de {product.get('name')} tamanho {item.size} mudou durante a conferência. "
                    f"Os {updated} ajuste(s) anterior(es) foram estornados; atualize os dados e confira novamente.",
                )

            try:
                movement = await _insert_movement(
                    product, item.size, difference,
                    "ENTRADA" if difference > 0 else "SAIDA",
                    "Ajuste por conferência de estoque",
                    user=user,
                    previous_quantity=_clean_number(current_quantity),
                    quantity_after=quantity,
                )
            except Exception:
                await _change_stock(item.product_id, item.size, -difference)
                for applied_movement in reversed(applied_movements):
                    await _reverse_movement(
                        applied_movement, user,
                        "Estorno de conferência interrompida por erro",
                    )
                raise
            applied_movements.append(movement)
            updated += 1
    except Exception:
        await _fail_stock_operation(operation)
        raise

    result = {"updated": updated}
    await _complete_stock_operation(operation, result)
    return result

@api.delete("/stock_movements/{mid}")
async def del_stock(mid: str, request: Request, user: dict = Depends(require_admin)):
    movement = await db.stock_movements.find_one({"id": mid})
    if not movement:
        raise HTTPException(404, "Movimentação não encontrada")
    if movement.get("order_id"):
        raise HTTPException(400, "Exclua o pedido relacionado para estornar esta movimentação")
    if movement.get("kind") == "ESTORNO":
        raise HTTPException(400, "Um estorno não pode ser estornado")
    if movement.get("reversed_at"):
        raise HTTPException(409, "Esta movimentação já foi estornada")
    if movement.get("stock_applied") is False:
        raise HTTPException(409, "Esta movimentação ainda não foi aplicada ao estoque")
    # Não apaga mais o registro: grava o estorno e marca o original.
    reversal = await _reverse_movement(
        movement, user, "Estorno manual de movimentação de estoque"
    )
    await audit_log("record.delete", user, request, {"collection": "stock_movements", "item_id": mid})
    return {
        "deleted": 1,
        "reversed": 1,
        "movement": {
            key: value for key, value in (reversal or {}).items()
            if key not in _MOVEMENT_INTERNAL_FIELDS
        },
    }

@api.post("/products/{pid}/desmontar")
async def desmontar_manual(
    pid: str,
    payload: dict,
    user: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    size = payload.get("size")
    qty = _integer_quantity(payload.get("qty", 1), "A quantidade", minimum=1)
    if not size:
        raise HTTPException(400, "Selecione um tamanho")
    p = await db.products.find_one({"id": pid}, {"_id": 0})
    if not p or not p.get("linked_ids"):
        raise HTTPException(400, "Produto sem vínculos de desmontagem")
    if not any(item.get("size") == size for item in p.get("sizes", [])):
        raise HTTPException(400, f"Tamanho {size} não cadastrado no produto {p.get('name')}")
    key = _normalize_stock_idempotency_key(
        idempotency_key or payload.get("idempotency_key")
    )
    fingerprint = _idempotency_fingerprint({"product_id": pid, "size": size, "qty": qty})
    operation = await _claim_stock_operation(user, "desmontar", key, fingerprint, total_qty=qty)
    if operation and operation.get("status") == "completed":
        return operation.get("result") or {"ok": True}
    completed = int((operation or {}).get("completed_qty") or 0)
    try:
        if await _stock_of(pid, size) < qty - completed:
            raise HTTPException(400, f"Estoque insuficiente de {p.get('name')} tamanho {size}")
        for _ in range(qty - completed):
            await _desmontar(p, size, "Desmontagem manual", prevent_negative=True, user=user)
            completed += 1
            if operation:
                await db.stock_operations.update_one(
                    {"id": operation["id"]}, {"$set": {"completed_qty": completed}}
                )
    except Exception:
        await _fail_stock_operation(operation)
        raise
    result = {"ok": True}
    await _complete_stock_operation(operation, result)
    return result

@api.post("/products/{pid}/montar")
async def montar_manual(
    pid: str,
    payload: ManualMontageInput,
    user: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    size = payload.size
    qty = payload.qty
    product = await db.products.find_one({"id": pid}, {"_id": 0})
    if not product:
        raise HTTPException(404, "Produto não encontrado")
    if not product.get("linked_ids"):
        raise HTTPException(400, "Produto sem vínculos para montagem")
    if not size:
        raise HTTPException(400, "Selecione um tamanho")
    if not any(item.get("size") == size for item in product.get("sizes", [])):
        raise HTTPException(400, f"Tamanho {size} não cadastrado no produto {product.get('name')}")
    key = _normalize_stock_idempotency_key(idempotency_key or payload.idempotency_key)
    fingerprint = _idempotency_fingerprint({"product_id": pid, "size": size, "qty": qty})
    operation = await _claim_stock_operation(user, "montar", key, fingerprint, total_qty=qty)
    if operation and operation.get("status") == "completed":
        return operation.get("result") or {"ok": True}
    completed = int((operation or {}).get("completed_qty") or 0)
    remaining = qty - completed
    try:
        for component_id in product["linked_ids"]:
            component = await db.products.find_one({"id": component_id}, {"_id": 0})
            if not component:
                raise HTTPException(400, f"Produto vinculado não encontrado: {component_id}")
            if not any(item.get("size") == size for item in component.get("sizes", [])):
                raise HTTPException(
                    400,
                    f"Tamanho {size} não cadastrado no componente {component.get('name')}",
                )
            if await _stock_of(component_id, size) < remaining:
                raise HTTPException(
                    400,
                    f"Estoque insuficiente de {component.get('name')} tamanho {size} para montar {qty} unidade(s)",
                )
        for _ in range(remaining):
            await _montar(product, size, "Montagem manual", user=user)
            completed += 1
            if operation:
                await db.stock_operations.update_one(
                    {"id": operation["id"]}, {"$set": {"completed_qty": completed}}
                )
    except Exception:
        await _fail_stock_operation(operation)
        raise
    result = {"ok": True}
    await _complete_stock_operation(operation, result)
    return result

# ---------- Orders ----------
async def _next_order_number() -> int:
    counter = await db.counters.find_one_and_update(
        {"_id": "orders"},
        {"$inc": {"seq": 1}},
        upsert=True,
        return_document=True,
    )
    if not counter:
        return 1
    return int(counter.get("seq") or 1)

async def _current_order_number() -> int:
    counter = await db.counters.find_one({"_id": "orders"}, {"seq": 1})
    latest_order = await db.orders.find_one({}, {"number": 1}, sort=[("number", -1)])
    return max(
        int((counter or {}).get("seq") or 0),
        int((latest_order or {}).get("number") or 0),
    )

async def _rollback_order_number_if_latest(order: dict) -> None:
    number = int(order.get("number") or 0)
    if number > 0:
        await db.counters.update_one(
            {"_id": "orders", "seq": number},
            {"$inc": {"seq": -1}},
        )

@api.get("/orders/number-sequence")
async def get_order_number_sequence(user: dict = Depends(require_admin)):
    return {"current_number": await _current_order_number()}

@api.put("/orders/number-sequence")
async def update_order_number_sequence(
    payload: OrderNumberSequenceUpdate,
    user: dict = Depends(require_admin),
):
    current_number = await _current_order_number()
    if payload.current_number < current_number:
        raise HTTPException(400, f"O número não pode ser menor que o número atual ({current_number})")
    await db.counters.update_one(
        {"_id": "orders"},
        {"$max": {"seq": payload.current_number}},
        upsert=True,
    )
    return {"current_number": await _current_order_number()}

ORDER_TYPES = ("VENDA", "TROCA", "DEVOLUCAO", "ORCAMENTO")
ORDER_STATUSES = ("Anotado", "Separado", "Entregue", "Retirado", "Cancelado")
ORDER_PAYMENTS = ("PIX", "Dinheiro", "Cartão", "Prazo")
ORDER_DELIVERY_TYPES = ("ENTREGA", "RETIRADA", "CORREIO", "A_PE", "UBER")
_IDEMPOTENCY_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$")

def _normalize_idempotency_key(value):
    """Valida a chave de idempotência enviada no header Idempotency-Key."""
    if value is None or str(value).strip() == "":
        return None
    key = str(value).strip()
    if not _IDEMPOTENCY_KEY_RE.match(key):
        raise HTTPException(422, "Chave de idempotência inválida")
    return key

def _valid_order_date(value):
    if value is None or value == "":
        return True
    text = str(value).strip()
    try:
        datetime.strptime(text[:10], "%Y-%m-%d")
    except ValueError:
        return False
    return len(text) == 10 or text[10] in ("T", " ")

async def _find_idempotent_order(user_id, key):
    if not key:
        return None
    order = await db.orders.find_one(
        {"created_by": user_id, "idempotency_key": key},
        {"_id": 0, "idempotency_key": 0},
    )
    return order

def _normalize_uber_details(order: dict):
    """Normaliza placa/modelo/horário do Uber sem bloquear formatos diferentes."""
    plate = order.get("uber_plate")
    if plate is not None:
        if not isinstance(plate, str) or len(plate) > 20:
            raise HTTPException(422, "Informe uma placa válida do Uber")
        order["uber_plate"] = plate.strip().upper() or None
    model = order.get("uber_car_model")
    if model is not None:
        if not isinstance(model, str) or len(model) > 80:
            raise HTTPException(422, "Informe um modelo de carro válido")
        order["uber_car_model"] = model.strip() or None
    pickup = order.get("uber_pickup_at")
    if pickup:
        if not isinstance(pickup, str) or not _valid_order_date(pickup):
            raise HTTPException(422, "Horário de retirada do Uber inválido")
    elif pickup == "":
        order["uber_pickup_at"] = None

def _normalize_invoice_number(order: dict):
    """Número da nota fiscal opcional: trim, vazio vira None, limite de tamanho."""
    value = order.get("invoice_number")
    if value is None:
        return
    if not isinstance(value, str) or len(value.strip()) > 44:
        raise HTTPException(422, "Informe um número de nota fiscal válido")
    order["invoice_number"] = value.strip() or None

def _fulfill_invoice_update(payload: dict) -> dict:
    """NF no concluir: só grava quando vem preenchida; vazia preserva a salva."""
    holder = {"invoice_number": payload.get("invoice_number")}
    _normalize_invoice_number(holder)
    if holder["invoice_number"]:
        return {"invoice_number": holder["invoice_number"]}
    return {}

def _validate_order_payload(order: dict, payload: dict, old: Optional[dict] = None):
    """Business validation for order create/update.

    On update, legacy values already stored (e.g. status "Orçamento") and
    legacy orders missing customer/items are tolerated when the request does
    not touch those fields, so status-only updates keep working; anything
    the request itself sets must be valid.
    """
    creating = old is None

    def field_touched(field):
        return creating or field in payload

    order_type = order.get("type") or "VENDA"
    if field_touched("type") and order_type not in ORDER_TYPES:
        raise HTTPException(422, f"Tipo de pedido inválido: {order_type}")
    status = order.get("status") or "Anotado"
    if field_touched("status") and status not in ORDER_STATUSES:
        raise HTTPException(422, f"Status de pedido inválido: {status}")
    payment = order.get("payment") or "PIX"
    if field_touched("payment") and payment not in ORDER_PAYMENTS:
        raise HTTPException(422, f"Forma de pagamento inválida: {payment}")
    delivery_type = order.get("delivery_type") or None
    if field_touched("delivery_type") and delivery_type is not None \
            and delivery_type not in ORDER_DELIVERY_TYPES:
        raise HTTPException(422, f"Tipo de entrega inválido: {delivery_type}")
    if any(field_touched(f) for f in ("uber_plate", "uber_car_model", "uber_pickup_at")):
        _normalize_uber_details(order)
        for f in ("uber_plate", "uber_car_model", "uber_pickup_at"):
            if f in payload:
                payload[f] = order.get(f)
    if field_touched("invoice_number"):
        _normalize_invoice_number(order)
        if "invoice_number" in payload:
            payload["invoice_number"] = order.get("invoice_number")
    for date_field, label in (("expected_date", "Data prevista"),
                              ("payment_due_date", "Vencimento do pagamento")):
        if field_touched(date_field) and not _valid_order_date(order.get(date_field)):
            raise HTTPException(422, f"{label} inválida; use AAAA-MM-DD")

    customer_name = str(order.get("customer_name") or "").strip()
    if (creating or "customer_id" in payload or "customer_name" in payload) \
            and not order.get("customer_id") and not customer_name:
        raise HTTPException(422, "Informe o cliente do pedido")

    items = order.get("items") or []
    if order_type == "VENDA" and (creating or "items" in payload or "type" in payload) and not items:
        raise HTTPException(422, "Adicione ao menos 1 item ao pedido de venda")

    if creating or "items" in payload:
        for item in items:
            try:
                quantity = float(item.get("qty", 1))
            except (TypeError, ValueError):
                raise HTTPException(422, "A quantidade dos itens deve ser um número inteiro maior que zero")
            if not math.isfinite(quantity) or quantity <= 0 or quantity != int(quantity):
                raise HTTPException(422, "A quantidade dos itens deve ser um número inteiro maior que zero")
            if order_type == "VENDA":
                try:
                    unit_price = float(item.get("unit_price", 0))
                except (TypeError, ValueError):
                    raise HTTPException(422, "Informe o preço unitário dos itens da venda")
                if not math.isfinite(unit_price) or unit_price <= 0:
                    raise HTTPException(422, "Informe um preço unitário maior que zero para os itens da venda")

    if creating or "returned_items" in payload:
        for item in order.get("returned_items") or []:
            try:
                quantity = float(item.get("qty", 1))
            except (TypeError, ValueError):
                raise HTTPException(422, "A quantidade dos itens devolvidos deve ser um número inteiro maior que zero")
            if not math.isfinite(quantity) or quantity <= 0 or quantity != int(quantity):
                raise HTTPException(422, "A quantidade dos itens devolvidos deve ser um número inteiro maior que zero")

    subtotal = money(sum(float(it.get("qty", 1)) * float(it.get("unit_price", 0)) for it in items))
    discount = money(order.get("discount", 0))
    if not math.isfinite(discount) or discount < 0:
        raise HTTPException(422, "O desconto deve ser um valor não negativo")
    if discount > subtotal and (creating or "discount" in payload or "items" in payload):
        raise HTTPException(422, "O desconto não pode ser maior que o subtotal do pedido")
    return subtotal

def _item_quantities(items) -> dict:
    totals = {}
    for item in items or []:
        key = (item.get("product_id"), item.get("size"))
        totals[key] = totals.get(key, 0) + float(item.get("qty", 1))
    return totals

async def _validate_returned_items(order: dict, payload: dict, old: Optional[dict] = None):
    """Trava de devolução/troca: o acumulado devolvido de um item não pode
    passar do que foi vendido no pedido original.

    Troca/devolução avulsa (sem pedido de origem) continua permitida, como
    hoje. Atualizações que não tocam nos campos de devolução (ex.: só
    status de um pedido antigo) não são revalidadas. O momento do crédito
    no estoque (Separado) não muda.
    """
    creating = old is None
    touched = creating or any(
        field in payload
        for field in ("returned_items", "original_order_id", "avulsa", "type")
    )
    if not touched or order.get("status") == "Cancelado":
        return
    returned = _item_quantities(order.get("returned_items"))
    if not returned:
        return
    order_type = order.get("type") or "VENDA"

    if order_type in ("TROCA", "DEVOLUCAO"):
        if order.get("avulsa"):
            return
        original_id = order.get("original_order_id")
        if not original_id:
            raise HTTPException(
                422,
                "Vincule a troca/devolução a um pedido de origem ou marque como avulsa",
            )
        if old is not None and original_id == old.get("id"):
            raise HTTPException(422, "O pedido de origem não pode ser o próprio pedido")
        original = await db.orders.find_one({"id": original_id}, {"_id": 0})
        if not original:
            raise HTTPException(422, "Pedido de origem da troca/devolução não encontrado")
        if (original.get("type") or "VENDA") != "VENDA":
            raise HTTPException(422, "O pedido de origem da troca/devolução deve ser uma venda")
        sold = _item_quantities(original.get("items"))
        already_returned = _item_quantities(original.get("returned_items"))
        linked = await db.orders.find(
            {
                "original_order_id": original_id,
                "type": {"$in": ["TROCA", "DEVOLUCAO"]},
                "status": {"$ne": "Cancelado"},
            },
            {"_id": 0, "id": 1, "returned_items": 1},
        ).to_list(5000)
        for linked_order in linked:
            if old is not None and linked_order.get("id") == old.get("id"):
                continue
            for key, quantity in _item_quantities(linked_order.get("returned_items")).items():
                already_returned[key] = already_returned.get(key, 0) + quantity
    elif order_type == "VENDA":
        # Devolução registrada no próprio pedido de venda: limitada aos
        # itens dele, somando as trocas/devoluções vinculadas.
        sold = _item_quantities(order.get("items"))
        already_returned = {}
        if old is not None:
            linked = await db.orders.find(
                {
                    "original_order_id": old.get("id"),
                    "type": {"$in": ["TROCA", "DEVOLUCAO"]},
                    "status": {"$ne": "Cancelado"},
                },
                {"_id": 0, "returned_items": 1},
            ).to_list(5000)
            for linked_order in linked:
                for key, quantity in _item_quantities(linked_order.get("returned_items")).items():
                    already_returned[key] = already_returned.get(key, 0) + quantity
    else:
        return

    names = {
        (item.get("product_id"), item.get("size")): item.get("name")
        for item in order.get("returned_items") or []
    }
    for key, quantity in returned.items():
        sold_quantity = sold.get(key, 0)
        previous = already_returned.get(key, 0)
        if previous + quantity > sold_quantity:
            product_name = names.get(key) or key[0]
            raise HTTPException(
                422,
                f"Devolução maior que a venda: {product_name} tamanho {key[1] or '-'} "
                f"vendeu {_clean_number(sold_quantity)}, já devolveu {_clean_number(previous)} "
                f"e esta devolução é de {_clean_number(quantity)}",
            )

async def _validate_order_stock(order: dict):
    items = order.get("items", []) + order.get("returned_items", [])
    product_ids = list(dict.fromkeys(item.get("product_id") for item in items if item.get("product_id")))
    products = await db.products.find(
        {"id": {"$in": product_ids}},
        {"_id": 0},
    ).to_list(len(product_ids)) if product_ids else []
    products_by_id = {product["id"]: product for product in products}
    for item in items:
        if not item.get("product_id"):
            raise HTTPException(400, "Selecione um produto para todos os itens do pedido")
        quantity = float(item.get("qty", 1))
        if not math.isfinite(quantity) or quantity <= 0:
            raise HTTPException(400, "A quantidade dos itens deve ser maior que zero")
        unit_price = float(item.get("unit_price", 0))
        if not math.isfinite(unit_price) or unit_price < 0:
            raise HTTPException(400, "O preço unitário deve ser um valor não negativo")
        product = products_by_id.get(item.get("product_id"))
        if not product:
            raise HTTPException(400, f"Produto do pedido não encontrado: {item.get('name') or item.get('product_id')}")
        sizes = product.get("sizes", [])
        if sizes and not any(size.get("size") == item.get("size") for size in sizes):
            raise HTTPException(400, f"Tamanho não cadastrado para {product.get('name')}")
    return products_by_id

async def _validate_order_stock_availability(order: dict, exclude_order_id: Optional[str] = None):
    products_by_id = await _validate_order_stock(order)
    sales = order.get("items", [])
    product_ids = list(products_by_id)
    parents = await db.products.find(
        {"linked_ids": {"$in": product_ids}},
        {"_id": 0},
    ).to_list(10000) if product_ids else []
    inventory = {}
    for product in [*products_by_id.values(), *parents]:
        for size in product.get("sizes", []):
            size_key = size.get("size") if size.get("size") is not None else "-"
            inventory.setdefault((product["id"], size_key), float(size.get("stock", 0)))

    if exclude_order_id:
        movements = await db.stock_movements.find(
            _active_movement_filter({"order_id": exclude_order_id})
        ).to_list(10000)
        for movement in movements:
            key = (movement.get("product_id"), _movement_stock_size(movement))
            if key in inventory:
                inventory[key] -= _stock_movement_delta(movement)

    for item in sales:
        product_id = item["product_id"]
        size = item.get("size")
        quantity = float(item.get("qty", 1))
        key = (product_id, size if size is not None else "-")
        available = inventory.get(key, 0)
        missing = quantity - available
        if missing > 0:
            for parent in parents:
                if product_id not in parent.get("linked_ids", []):
                    continue
                parent_key = (parent["id"], key[1])
                while missing > 0 and inventory.get(parent_key, 0) > 0:
                    inventory[parent_key] -= 1
                    inventory[key] = inventory.get(key, 0) + 1
                    missing -= 1
                if missing <= 0:
                    break
        available = inventory.get(key, 0)
        if available < quantity:
            product = products_by_id[product_id]
            raise HTTPException(
                400,
                f"Estoque insuficiente para {product.get('name')} "
                f"(tamanho {size or '-'}): disponível {max(available, 0):g}, "
                f"solicitado {quantity:g}",
            )
        inventory[key] = available - quantity

async def _snapshot_order_commissions(items: list, previous_items: Optional[list] = None) -> list:
    product_ids = list(dict.fromkeys(item.get("product_id") for item in items if item.get("product_id")))
    products = await db.products.find(
        {"id": {"$in": product_ids}},
        {"_id": 0, "id": 1, "commission": 1},
    ).to_list(len(product_ids)) if product_ids else []
    product_commissions = {
        product["id"]: float(product.get("commission", 1) if product.get("commission") is not None else 1)
        for product in products
    }

    previous_commissions = {}
    for item in previous_items or []:
        key = (item.get("product_id"), item.get("size"))
        previous_commissions.setdefault(key, []).append(item.get("commission_value"))

    snapshots = []
    for item in items:
        key = (item.get("product_id"), item.get("size"))
        prior_values = previous_commissions.get(key, [])
        commission = prior_values.pop(0) if prior_values else None
        if commission is None:
            commission = product_commissions.get(item.get("product_id"), 1)
        snapshots.append({**item, "commission_value": float(commission)})
    return snapshots

async def _apply_order_stock(order: dict, user: Optional[dict] = None):
    """Decrement stock for VENDA/TROCA out items; add for DEVOLUCAO/returned items."""
    products_by_id = await _validate_order_stock(order)
    log = order.get("log", [])
    sales = order.get("items", [])
    sales_totals = {}
    for item in sales:
        key = (item["product_id"], item.get("size"))
        sales_totals[key] = sales_totals.get(key, 0) + float(item.get("qty", 1))

    enough_stock_without_disassembly = all(
        next(
            (float(size.get("stock", 0)) for size in products_by_id[product_id].get("sizes", []) if size.get("size") == size_name),
            0,
        ) >= quantity
        for (product_id, size_name), quantity in sales_totals.items()
    )
    for item in sales:
        product_id = item["product_id"]
        size = item.get("size")
        quantity = float(item.get("qty", 1))
        product = products_by_id[product_id]
        if not enough_stock_without_disassembly:
            await _cover_shortage(product, size, quantity, order, log, user=user)
        await _move_stock(
            product, size, -quantity, "SAIDA",
            f"{order.get('type')} pedido #{order.get('number')}",
            order["id"], user=user, prevent_negative=True,
        )

    for ri in order.get("returned_items", []):
        pid = ri["product_id"]
        size = ri.get("size")
        qty = float(ri.get("qty", 1))
        prod = products_by_id[pid]
        await _move_stock(
            prod, size, qty, "ENTRADA",
            f"Devolução pedido #{order.get('number')} - {ri.get('reason') or ''}",
            order["id"], user=user,
        )
    update = {"stock_applied": True}
    if log:
        update["log"] = log
    await db.orders.update_one(
        {"id": order["id"]},
        {"$set": update, "$unset": {"stock_application_started_at": ""}},
    )

async def _active_order_movements(order_id: str) -> list:
    """Movimentos do pedido com efeito vigente no saldo, incluindo os
    marcados como ignorados pelo "voltar para Anotado sem movimentar"
    (o efeito deles continua no saldo). Estornados e ESTORNO ficam fora."""
    return await db.stock_movements.find(
        _active_movement_filter({"order_id": order_id})
    ).sort("created_at", 1).to_list(10000)

async def _reverse_order_stock(order_id: str, mark_unapplied: bool = True, user: Optional[dict] = None):
    """Estorna todos os movimentos vigentes do pedido, sem apagar nenhum:
    cada original é marcado como estornado e ganha um movimento ESTORNO."""
    movements = await _active_order_movements(order_id)
    for movement in movements:
        await _reverse_movement(
            movement, user, f"Estorno de movimentação do pedido ({movement.get('kind')})"
        )
    if mark_unapplied:
        await db.orders.update_one(
            {"id": order_id},
            {"$set": {"stock_applied": False}, "$unset": {"stock_application_started_at": ""}},
        )

async def _cancel_order_stock(order_id: str, user: Optional[dict] = None):
    """Cancelar desfaz o pedido inteiro no estoque, incluindo a entrada do
    item devolvido numa troca/devolução (antes ela ficava somada)."""
    movements = await _active_order_movements(order_id)
    legacy_blank_size_returns = [
        movement for movement in movements
        if movement.get("kind") == "ENTRADA"
        and movement.get("stock_size") is None
        and not movement.get("size")
    ]
    for movement in legacy_blank_size_returns:
        # Normalização legada: a devolução antiga sem tamanho foi creditada
        # na variação "-" em vez da variação "" do produto.
        quantity = _stock_movement_delta(movement)
        await _change_stock(movement["product_id"], "-", -quantity)
        await _change_stock(movement["product_id"], "", quantity)
        await db.stock_movements.update_one(
            {"_id": movement["_id"]},
            {"$set": {"stock_size": ""}},
        )
        movement["stock_size"] = ""
    for movement in movements:
        await _reverse_movement(
            movement, user, "Estorno por cancelamento do pedido"
        )
    await db.orders.update_one(
        {"id": order_id},
        {"$set": {"stock_applied": False}, "$unset": {"stock_application_started_at": ""}},
    )

async def _has_order_stock_movements(order_id: str) -> bool:
    return await db.stock_movements.count_documents(
        _active_movement_filter({"order_id": order_id})
    ) > 0

async def _order_stock_movements_match(order: dict) -> bool:
    expected = {}
    for kind, field in (("SAIDA", "items"), ("ENTRADA", "returned_items")):
        for item in order.get(field, []):
            key = (kind, item.get("product_id"), item.get("size"))
            expected[key] = expected.get(key, 0) + float(item.get("qty", 1))

    actual = {}
    movements = await db.stock_movements.find(
        _active_movement_filter({
            "order_id": order["id"],
            "kind": {"$in": ["SAIDA", "ENTRADA"]},
        }),
        {"_id": 0, "kind": 1, "product_id": 1, "size": 1, "stock_size": 1, "qty": 1},
    ).to_list(10000)
    for movement in movements:
        if movement.get("stock_size") is None and not movement.get("size"):
            return False
        key = (movement.get("kind"), movement.get("product_id"), movement.get("size"))
        actual[key] = actual.get(key, 0) + float(movement.get("qty", 0))

    return expected.keys() == actual.keys() and all(
        abs(expected[key] - actual[key]) < 1e-9 for key in expected
    )

async def _reset_incomplete_stock_application(order: dict) -> bool:
    if (
        not _order_should_apply_stock(order)
        or order.get("stock_applied") is not True
        or await _order_stock_movements_match(order)
    ):
        return False
    result = await db.orders.update_one(
        {"id": order["id"], "stock_applied": True},
        {"$set": {"stock_applied": False}, "$unset": {"stock_application_started_at": ""}},
    )
    return result.matched_count > 0

async def _claim_order_stock_operation(order_id: str) -> Optional[str]:
    """Claim por pedido para qualquer operação de estoque (aplicar, estornar,
    cancelar, excluir), evitando estorno/aplicação em dobro concorrente."""
    token = new_id()
    stale_before = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    result = await db.orders.update_one(
        {
            "id": order_id,
            "$or": [
                {"stock_operation_started_at": {"$exists": False}},
                {"stock_operation_started_at": None},
                {"stock_operation_started_at": {"$lte": stale_before}},
            ],
        },
        {"$set": {"stock_operation_started_at": now_iso(), "stock_operation_token": token}},
    )
    return token if result.matched_count else None

async def _release_order_stock_operation(order_id: str, token: Optional[str]):
    if token:
        await db.orders.update_one(
            {"id": order_id, "stock_operation_token": token},
            {"$unset": {"stock_operation_started_at": "", "stock_operation_token": ""}},
        )

async def _sync_order_stock_to_status(order: dict, user: Optional[dict] = None):
    token = await _claim_order_stock_operation(order["id"])
    if token is None:
        raise HTTPException(409, "O estoque deste pedido está sendo atualizado; tente novamente")
    try:
        await _sync_order_stock_to_status_locked(order, user)
    finally:
        await _release_order_stock_operation(order["id"], token)

async def _sync_order_stock_to_status_locked(order: dict, user: Optional[dict] = None):
    supported_order_type = order.get("type") in ("VENDA", "TROCA", "DEVOLUCAO")
    if order.get("status") == "Cancelado":
        if await _has_order_stock_movements(order["id"]) or order.get("stock_applied"):
            await _cancel_order_stock(order["id"], user=user)
        return
    if not _order_should_apply_stock(order) or not supported_order_type:
        movements = await _active_order_movements(order["id"])
        if movements:
            detached = any(movement.get("stock_sync_ignored") for movement in movements)
            if detached and await _order_stock_movements_match(order):
                # "Voltar para Anotado sem movimentar": o efeito continua no
                # saldo e os itens não mudaram; nada a estornar nem reaplicar.
                await db.orders.update_one(
                    {"id": order["id"]},
                    {"$set": {"stock_applied": True}, "$unset": {"stock_application_started_at": ""}},
                )
                return
            await _reverse_order_stock(order["id"], user=user)
        elif order.get("stock_applied"):
            await db.orders.update_one(
                {"id": order["id"]},
                {"$set": {"stock_applied": False}, "$unset": {"stock_application_started_at": ""}},
            )
        return

    if await _order_stock_movements_match(order):
        # Inclui o caso preserve_stock: os movimentos ignorados já estão
        # aplicados no saldo, então separar/entregar de novo NÃO baixa
        # segunda vez; só reativa os movimentos.
        await db.stock_movements.update_many(
            {"order_id": order["id"], "stock_sync_ignored": True},
            {"$unset": {
                "stock_sync_ignored": "",
                "stock_sync_ignored_at": "",
                "stock_sync_ignored_by": "",
            }},
        )
        if order.get("stock_applied") is not True:
            await db.orders.update_one(
                {"id": order["id"]},
                {"$set": {"stock_applied": True}, "$unset": {"stock_application_started_at": ""}},
            )
        return

    await _validate_order_stock_availability(order, exclude_order_id=order["id"])
    if order.get("stock_applied") is True:
        await _reset_incomplete_stock_application(order)
    if not await _claim_order_stock_application(order["id"]):
        raise HTTPException(409, "O estoque deste pedido está sendo atualizado; tente novamente")
    try:
        if await _has_order_stock_movements(order["id"]):
            await _reverse_order_stock(order["id"], mark_unapplied=False, user=user)
        await _apply_order_stock(order, user=user)
    except Exception:
        if await _has_order_stock_movements(order["id"]):
            await _reverse_order_stock(order["id"], mark_unapplied=False, user=user)
        await _release_order_stock_claim(order["id"])
        raise

async def _claim_order_stock_application(order_id: str) -> bool:
    stale_before = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    result = await db.orders.update_one(
        {
            "id": order_id,
            "stock_applied": {"$ne": True},
            "$or": [
                {"stock_application_started_at": {"$exists": False}},
                {"stock_application_started_at": None},
                {"stock_application_started_at": {"$lte": stale_before}},
            ],
        },
        {"$set": {"stock_application_started_at": now_iso()}},
    )
    return result.matched_count > 0

async def _release_order_stock_claim(order_id: str):
    await db.orders.update_one(
        {"id": order_id, "stock_applied": {"$ne": True}},
        {"$unset": {"stock_application_started_at": ""}},
    )

def _order_is_fulfilled(order: dict) -> bool:
    return order.get("status") in ("Entregue", "Retirado")

def _order_should_apply_stock(order: dict) -> bool:
    return order.get("status") in ("Separado", "Entregue", "Retirado")

async def _refresh_day_closure(day: Optional[str], user: dict):
    if not day:
        return
    closure = await db.day_closures.find_one({"date": day}, {"_id": 0})
    if not closure:
        return
    report = await _build_day_closure(day, user, closure)
    await db.day_closures.update_one(
        {"date": day},
        {"$set": {
            "summary": report["summary"],
            "orders": report["orders"],
            "stock_movements": report["stock_movements"],
            "expenses": report["expenses"],
        }},
    )

async def _remove_order_delivery_trips(order_id: str, user: dict):
    trips = await db.expenses.find(
        {"order_id": order_id, "type": "VIAGEM"}
    ).to_list(100)
    trip_days = {
        day
        for day in (_business_date(trip.get("date")) for trip in trips)
        if day
    }
    for trip in trips:
        await _change_vehicle_km(
            trip.get("vehicle_id"), -float(trip.get("km") or 0)
        )
    if trips:
        await db.expenses.delete_many({"order_id": order_id, "type": "VIAGEM"})
    for day in trip_days:
        await _refresh_day_closure(day, user)

def _stock_relevant_order_fields(order: dict) -> dict:
    return {
        "type": order.get("type"),
        "items": [
            {key: item.get(key) for key in ("product_id", "size", "qty")}
            for item in order.get("items", [])
        ],
        "returned_items": [
            {key: item.get(key) for key in ("product_id", "size", "qty")}
            for item in order.get("returned_items", [])
        ],
    }

@api.get("/orders")
async def list_orders(user: dict = Depends(get_current_user)):
    return await db.orders.find(
        {}, {"_id": 0, "signature": 0, "idempotency_key": 0}
    ).sort("created_at", -1).to_list(5000)

@api.get("/orders/{oid}")
async def get_order(oid: str, user: dict = Depends(get_current_user)):
    order = await db.orders.find_one({"id": oid}, {"_id": 0, "idempotency_key": 0})
    if not order:
        raise HTTPException(404, "Pedido não encontrado")
    return order

@api.post("/orders/{oid}/whatsapp-shared")
async def mark_order_whatsapp_shared(oid: str, user: dict = Depends(get_current_user)):
    result = await db.orders.update_one(
        {"id": oid},
        {"$set": {"whatsapp_shared_at": now_iso()}, "$inc": {"whatsapp_share_count": 1}},
    )
    if not result.matched_count:
        raise HTTPException(404, "Pedido não encontrado")
    return await db.orders.find_one({"id": oid}, {"_id": 0})

@api.post("/orders")
async def create_order(
    payload: dict,
    user: dict = Depends(get_current_user),
    idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
):
    # Retry com a mesma chave (ex.: rede caiu após gravar) devolve o pedido
    # já criado, sem novo número, comissão ou baixa de estoque.
    key = _normalize_idempotency_key(idempotency_key)
    if key:
        existing = await _find_idempotent_order(user["id"], key)
        if existing:
            return existing
    payload.pop("idempotency_key", None)
    payload.pop("created_by", None)
    if payload.get("payment") != "Prazo":
        payload["payment_due_date"] = None
    for date_field in ("expected_date", "payment_due_date", "delivery_type"):
        if payload.get(date_field) == "":
            payload[date_field] = None
    assigned_vendor_id = user.get("vendor_id") if user.get("role") == "vendedor" else None
    assigned_vendor = None
    if assigned_vendor_id:
        assigned_vendor = await db.vendors.find_one({"id": assigned_vendor_id}, {"_id": 0, "name": 1})
        if not assigned_vendor:
            raise HTTPException(400, "O vendedor vinculado a este usuário não existe mais")
    _validate_order_payload(payload, payload)
    await _validate_returned_items(payload, payload)
    if payload.get("items") or payload.get("returned_items"):
        await _validate_order_stock(payload)
    if payload.get("items"):
        payload["items"] = await _snapshot_order_commissions(payload["items"])
    payload["number"] = await _next_order_number()
    if assigned_vendor_id:
        payload["vendor_id"] = assigned_vendor_id
        payload["vendor_name"] = assigned_vendor["name"]
    elif user.get("role") == "vendedor":
        # Sem vínculo, a venda é do próprio usuário: não dá para lançar
        # em nome de outro vendedor (comissão de terceiro).
        payload["vendor_id"] = user["id"]
        payload["vendor_name"] = user.get("name")
    elif payload.get("vendor_id"):
        chosen_vendor = await db.vendors.find_one(
            {"id": payload["vendor_id"]}, {"_id": 0, "name": 1}
        )
        if not chosen_vendor:
            raise HTTPException(400, "Vendedor do pedido não encontrado")
        payload["vendor_name"] = chosen_vendor["name"]
    else:
        payload["vendor_id"] = user["id"]
        payload["vendor_name"] = user.get("name")
    # compute totals
    items = payload.get("items", [])
    subtotal = money(sum(float(it.get("qty", 1)) * float(it.get("unit_price", 0)) for it in items))
    for it in items:
        it["subtotal"] = money(float(it.get("qty", 1)) * float(it.get("unit_price", 0)))
    discount = money(payload.get("discount", 0))
    if not math.isfinite(discount) or discount < 0:
        raise HTTPException(400, "O desconto deve ser um valor não negativo")
    payload["discount"] = discount
    payload["total"] = money(max(0, subtotal - discount))
    obj = Order(**payload)
    doc = obj.model_dump()
    if doc["status"] == "Separado":
        doc["separated_at"] = now_iso()
    if _order_is_fulfilled(doc):
        raise HTTPException(400, "Conclua o pedido pela ação Entregar/Retirar")
    if _order_should_apply_stock(doc) and doc.get("type") in ("VENDA", "TROCA", "DEVOLUCAO"):
        await _validate_order_stock_availability(doc)
    if not doc.get("customer_id"):
        customer_name = str(doc.get("customer_name") or "").strip()
        if customer_name:
            customer = await db.customers.find_one(
                {"name": {"$regex": f"^{re.escape(customer_name)}$", "$options": "i"}},
                {"_id": 0},
            )
            if not customer:
                customer = Customer(name=customer_name).model_dump()
                await db.customers.insert_one(customer.copy())
            doc["customer_id"] = customer["id"]
            doc["customer_name"] = customer["name"]
    doc["created_by"] = user["id"]
    if key:
        doc["idempotency_key"] = key
    try:
        await db.orders.insert_one(doc)
    except DuplicateKeyError:
        # Corrida entre duas tentativas simultâneas com a mesma chave:
        # o índice único parcial garante um só pedido; devolve o vencedor.
        existing = await _find_idempotent_order(user["id"], key)
        if existing:
            return existing
        raise
    try:
        await _sync_order_stock_to_status(doc, user=user)
    except Exception:
        await db.orders.delete_one({"id": doc["id"]})
        raise
    if doc["status"] in ACTIVE_STATUSES and doc["type"] in ("VENDA",):
        await _record_commission(doc)
    return await db.orders.find_one({"id": doc["id"]}, {"_id": 0, "idempotency_key": 0})

async def _update_order(oid: str, payload: dict, user: dict, allow_fulfillment: bool = False):
    old = await db.orders.find_one({"id": oid})
    if not old:
        raise HTTPException(404, "Pedido não encontrado")
    preserve_stock = payload.pop("preserve_stock", False)
    if not isinstance(preserve_stock, bool):
        raise HTTPException(400, "A opção de manter o estoque deve ser booleana")
    if preserve_stock and user.get("role") != "admin":
        raise HTTPException(403, "Somente administradores podem alterar o pedido sem movimentar o estoque")
    if preserve_stock and payload.get("status") != "Anotado":
        raise HTTPException(400, "A opção de manter o estoque só pode ser usada ao voltar para Anotado")
    if (
        "status" in payload
        and payload["status"] != old.get("status")
        and not allow_fulfillment
        and user.get("role") != "admin"
    ):
        if user.get("role") == "vendedor" and payload["status"] not in ("Separado", "Cancelado"):
            raise HTTPException(403, "Vendedores podem alterar pedidos somente para Separado ou Cancelado")
        if _order_is_fulfilled(old):
            raise HTTPException(403, "Somente administradores podem alterar o status de um pedido concluído")
        if _order_is_fulfilled({"status": payload["status"]}):
            raise HTTPException(400, "Use a ação Entregar/Retirar para concluir o pedido")
    payload.pop("id", None)
    payload.pop("number", None)
    payload.pop("idempotency_key", None)
    payload.pop("created_by", None)
    for date_field in ("expected_date", "payment_due_date", "delivery_type"):
        if payload.get(date_field) == "":
            payload[date_field] = None
    effective_payment = payload.get("payment", old.get("payment"))
    if effective_payment != "Prazo" and ("payment" in payload or "payment_due_date" in payload):
        payload["payment_due_date"] = None
    payload.pop("fulfilled_at", None)
    payload.pop("separated_at", None)
    payload.pop("stock_applied", None)
    _validate_order_payload({**old, **payload}, payload, old=old)
    items = payload.get("items", old.get("items", []))
    subtotal = money(sum(float(it.get("qty", 1)) * float(it.get("unit_price", 0)) for it in items))
    for it in items:
        it["subtotal"] = money(float(it.get("qty", 1)) * float(it.get("unit_price", 0)))
    payload["items"] = items
    discount = money(payload.get("discount", old.get("discount", 0)))
    if not math.isfinite(discount) or discount < 0:
        raise HTTPException(400, "O desconto deve ser um valor não negativo")
    payload["discount"] = discount
    payload["total"] = money(max(0, subtotal - discount))
    candidate = {**old, **payload}
    await _validate_returned_items(candidate, payload, old=old)
    if "items" in payload or "returned_items" in payload:
        await _validate_order_stock(candidate)
    if "items" in payload:
        payload["items"] = await _snapshot_order_commissions(items, old.get("items", []))
        candidate = {**old, **payload}
    stock_fields_changed_before_update = (
        _stock_relevant_order_fields(old) != _stock_relevant_order_fields(candidate)
    )
    if _order_is_fulfilled(candidate):
        if not _order_is_fulfilled(old) or stock_fields_changed_before_update:
            payload["fulfilled_at"] = now_iso()
    elif old.get("fulfilled_at") is not None:
        payload["fulfilled_at"] = None
    if candidate.get("status") == "Separado":
        if old.get("status") != "Separado":
            payload["separated_at"] = now_iso()
    elif old.get("separated_at") is not None:
        payload["separated_at"] = None
    if (
        _order_is_fulfilled(candidate)
        and candidate.get("type") in ("VENDA", "TROCA", "DEVOLUCAO")
    ):
        await _validate_order_stock(candidate)
    if (
        _order_should_apply_stock(candidate)
        and candidate.get("type") in ("VENDA", "TROCA", "DEVOLUCAO")
        and not await _order_stock_movements_match(candidate)
    ):
        await _validate_order_stock_availability(candidate, exclude_order_id=oid)
    if allow_fulfillment:
        update_result = await db.orders.update_one(
            {"id": oid, "status": old.get("status")},
            {"$set": payload},
        )
        if not update_result.matched_count:
            raise HTTPException(409, "O pedido foi alterado por outra operação; atualize a tela e tente novamente")
    else:
        await db.orders.update_one({"id": oid}, {"$set": payload})
    doc = await db.orders.find_one({"id": oid}, {"_id": 0})
    try:
        if preserve_stock:
            await db.stock_movements.update_many(
                _active_movement_filter(
                    {"order_id": oid, "stock_sync_ignored": {"$ne": True}}
                ),
                {"$set": {
                    "stock_sync_ignored": True,
                    "stock_sync_ignored_at": now_iso(),
                    "stock_sync_ignored_by": user.get("id"),
                }},
            )
            await db.orders.update_one(
                {"id": oid},
                {"$set": {"stock_applied": False}, "$unset": {"stock_application_started_at": ""}},
            )
        else:
            await _sync_order_stock_to_status(doc, user=user)
    except Exception:
        restore_fields = {key: old[key] for key in payload if key in old}
        unset_fields = {key: "" for key in payload if key not in old}
        rollback_filter = {"id": oid, **{key: doc.get(key) for key in payload}}
        rollback_update = {}
        if restore_fields:
            rollback_update["$set"] = restore_fields
        if unset_fields:
            rollback_update["$unset"] = unset_fields
        if rollback_update:
            rollback_result = await db.orders.update_one(rollback_filter, rollback_update)
            if not rollback_result.matched_count:
                raise HTTPException(
                    409,
                    "Não foi possível reverter a conclusão do pedido; atualize a tela e confira o status",
                )
        raise
    if _order_is_fulfilled(old) and not _order_is_fulfilled(doc):
        await _remove_order_delivery_trips(oid, user)
    doc = await db.orders.find_one({"id": oid}, {"_id": 0})
    if doc.get("type") == "VENDA":
        await _record_commission(doc)
    elif doc.get("type") in ("TROCA", "DEVOLUCAO"):
        original_order = await db.orders.find_one({"id": doc.get("original_order_id")}, {"_id": 0})
        if original_order and original_order.get("type") == "VENDA":
            await _record_commission(original_order)
    doc.pop("idempotency_key", None)
    if not _order_is_fulfilled(old) and _order_is_fulfilled(doc):
        _notify_occurrence(order_fulfilled_notification(doc), actor_id=user["id"])
    return doc

@api.put("/orders/{oid}")
async def update_order(oid: str, payload: dict, user: dict = Depends(get_current_user)):
    return await _update_order(oid, payload, user)

@api.post("/orders/{oid}/repair-stock")
async def repair_order_stock(oid: str, user: dict = Depends(get_current_user)):
    if user.get("role") != "admin":
        raise HTTPException(403, "Somente administradores podem corrigir baixas de estoque")
    order = await db.orders.find_one({"id": oid}, {"_id": 0})
    if not order:
        raise HTTPException(404, "Pedido não encontrado")
    if not _order_is_fulfilled(order) or order.get("type") not in ("VENDA", "TROCA", "DEVOLUCAO"):
        raise HTTPException(400, "Somente pedidos concluídos podem ter a baixa corrigida")
    await _sync_order_stock_to_status(order, user=user)
    return await db.orders.find_one({"id": oid}, {"_id": 0})

@api.post("/orders/{oid}/sync-stock-status")
async def sync_order_stock_status(oid: str, user: dict = Depends(get_current_user)):
    if user.get("role") != "admin":
        raise HTTPException(403, "Somente administradores podem sincronizar o estoque dos pedidos")
    order = await db.orders.find_one({"id": oid}, {"_id": 0})
    if not order:
        raise HTTPException(404, "Pedido não encontrado")
    await _sync_order_stock_to_status(order, user=user)
    return await db.orders.find_one({"id": oid}, {"_id": 0})

@api.post("/orders/{oid}/fulfill")
async def fulfill_order(oid: str, payload: dict, user: dict = Depends(get_current_user)):
    order = await db.orders.find_one({"id": oid}, {"_id": 0})
    if not order:
        raise HTTPException(404, "Pedido não encontrado")
    if _order_is_fulfilled(order):
        raise HTTPException(400, "O pedido já foi entregue ou retirado")
    delivery_type = payload.get("delivery_type")
    if delivery_type not in ORDER_DELIVERY_TYPES:
        raise HTTPException(400, "Selecione entrega ou retirada")
    update = {
        "status": "Retirado" if delivery_type == "RETIRADA" else "Entregue",
        "delivery_type": delivery_type,
    }
    if delivery_type == "UBER":
        uber = {f: payload.get(f) for f in ("uber_plate", "uber_car_model", "uber_pickup_at")}
        _normalize_uber_details(uber)
        update.update(uber)
    else:
        update.update({"uber_plate": None, "uber_car_model": None, "uber_pickup_at": None})
    update.update(_fulfill_invoice_update(payload))
    signer_name = payload.get("signer_name")
    if signer_name is not None:
        if not isinstance(signer_name, str) or len(signer_name) > 200:
            raise HTTPException(400, "Informe um nome válido para quem está assinando")
        update["signer_name"] = signer_name.strip() or None
    # A pé/Uber/correio/retirada não usam veículo da loja: ignora veículo
    # enviado e limpa qualquer vínculo anterior, sem viagem/combustível.
    vehicle_id = payload.get("vehicle_id") if delivery_type == "ENTREGA" else None
    if delivery_type != "ENTREGA":
        update.update({"vehicle_id": None, "vehicle_name": None})
    if vehicle_id:
        vehicle = await db.vehicles.find_one({"id": vehicle_id, "active": {"$ne": False}}, {"_id": 0})
        if not vehicle:
            raise HTTPException(400, "Veículo não encontrado ou inativo")
        update.update({"vehicle_id": vehicle_id, "vehicle_name": vehicle["name"]})
    signature = payload.get("signature")
    if user.get("role") != "admin" and not signature:
        raise HTTPException(400, "Solicite a assinatura do cliente antes de concluir o pedido")
    if signature:
        if not isinstance(signature, str) or not signature.startswith("data:image/png;base64,") or len(signature) > 1_500_000:
            raise HTTPException(400, "Assinatura inválida")
        update["signature"] = signature
    completed = await _update_order(oid, update, user, allow_fulfillment=True)
    if signature and order.get("customer_id"):
        await db.customers.update_one({"id": order["customer_id"]}, {"$set": {"signature": signature}})
    if delivery_type == "ENTREGA":
        customer = await db.customers.find_one({"id": order.get("customer_id")}, {"_id": 0}) if order.get("customer_id") else None
        distance = max(float((customer or {}).get("distance_km") or 0), 0)
        round_trip = max(float((customer or {}).get("round_trip_km") or 0), 0)
        trip = {
            "id": new_id(),
            "type": "VIAGEM",
            "description": f"Entrega do pedido #{order.get('number')}",
            "amount": 0,
            "quantity": 0,
            "remaining_quantity": 0,
            "date": now_iso(),
            "km": round(round_trip or distance * 2, 2),
            "route": f"Depósito → {(customer or {}).get('address') or order.get('customer_name') or 'Cliente'} → Depósito",
            "destination_type": "cliente" if customer else None,
            "destination_id": customer.get("id") if customer else None,
            "vehicle_id": completed.get("vehicle_id"),
            "vehicle_name": completed.get("vehicle_name"),
            "order_id": oid,
            "fuel_cost": 0,
            "fuel_liters": 0,
            "fuel_price_per_liter": 0,
            "toll_cost": 0,
            "avg_consumption": 0,
        }
        await _prepare_trip(trip)
        await db.expenses.insert_one(trip)
        await _change_vehicle_km(trip.get("vehicle_id"), float(trip.get("km") or 0))
        await _refresh_day_closure(_business_date(trip.get("date")), user)
    return completed

@api.delete("/orders/{oid}")
async def delete_order(oid: str, request: Request, user: dict = Depends(require_admin)):
    order = await db.orders.find_one({"id": oid})
    if not order:
        raise HTTPException(404, "Pedido não encontrado")
    token = await _claim_order_stock_operation(oid)
    if token is None:
        raise HTTPException(409, "O estoque deste pedido está sendo atualizado; tente novamente")
    try:
        # Estorna tudo que ainda tem efeito no saldo, incluindo movimentos
        # ignorados pelo preserve_stock. O histórico NÃO é apagado: os
        # originais ficam marcados como estornados, com os ESTORNO ao lado.
        if await _has_order_stock_movements(oid):
            await _reverse_order_stock(oid, user=user)
    except Exception:
        await _release_order_stock_operation(oid, token)
        raise
    await db.orders.delete_one({"id": oid})
    await _remove_order_delivery_trips(oid, user)
    await db.commissions.delete_many({"order_id": oid})
    if order.get("type") in ("TROCA", "DEVOLUCAO") and order.get("original_order_id"):
        original_order = await db.orders.find_one({"id": order["original_order_id"]}, {"_id": 0})
        if original_order and original_order.get("type") == "VENDA":
            await _record_commission(original_order)
    await _rollback_order_number_if_latest(order)
    await audit_log(
        "record.delete",
        user,
        request,
        {"collection": "orders", "item_id": oid, "order_number": order.get("number")},
    )
    return {"deleted": 1}

# ---------- Commissions ----------
async def _record_commission(order: dict):
    exists = await db.commissions.find_one({"order_id": order["id"]})
    if order.get("status") not in ACTIVE_STATUSES:
        if exists:
            await db.commissions.update_one(
                {"id": exists["id"]},
                {"$set": {"items_count": 0, "amount": 0}},
            )
        return

    items = order.get("items", [])
    returned_order_ids = []
    if _order_is_fulfilled(order):
        returned_order_ids.append(order["id"])
        linked_returns = await db.orders.find(
            {
                "original_order_id": order["id"],
                "type": {"$in": ["TROCA", "DEVOLUCAO"]},
            },
            {"_id": 0, "id": 1},
        ).to_list(5000)
        returned_order_ids.extend(item["id"] for item in linked_returns)

    returned_quantities = {}
    if returned_order_ids:
        movements = await db.stock_movements.find(
            _active_movement_filter(
                {"order_id": {"$in": returned_order_ids}, "kind": "ENTRADA"}
            ),
            {"_id": 0, "product_id": 1, "size": 1, "qty": 1},
        ).to_list(10000)
        for movement in movements:
            key = (movement.get("product_id"), movement.get("size"))
            returned_quantities[key] = returned_quantities.get(key, 0) + float(movement.get("qty", 0))

    commission_items = 0
    amount = 0.0
    for item in items:
        quantity = max(float(item.get("qty", 1)), 0)
        key = (item.get("product_id"), item.get("size"))
        returned_quantity = min(quantity, returned_quantities.get(key, 0))
        returned_quantities[key] = max(returned_quantities.get(key, 0) - returned_quantity, 0)
        kept_quantity = quantity - returned_quantity
        commission_items += kept_quantity
        commission_value = float(item.get("commission_value", 1))
        amount += kept_quantity * commission_value

    values = {
        "items_count": int(commission_items),
        "amount": round(amount, 2),
    }
    if exists:
        await db.commissions.update_one({"id": exists["id"]}, {"$set": values})
        return

    com = {
        "id": new_id(),
        "order_id": order["id"],
        "order_number": order.get("number", 0),
        "vendor_id": order.get("vendor_id"),
        "vendor_name": order.get("vendor_name"),
        **values,
        "paid": False,
        "created_at": now_iso(),
    }
    await db.commissions.insert_one(com)

@api.get("/commissions")
async def list_commissions(user: dict = Depends(get_current_user)):
    return await db.commissions.find({}, {"_id": 0}).sort("created_at", -1).to_list(5000)

@api.put("/commissions/{cid}")
async def update_commission(cid: str, payload: dict, request: Request, user: dict = Depends(require_admin)):
    allowed_fields = {
        "order_id", "order_number", "vendor_id", "vendor_name",
        "items_count", "amount", "month", "created_at",
    }
    payload = {key: value for key, value in payload.items() if key in allowed_fields}
    if payload:
        await db.commissions.update_one({"id": cid}, {"$set": payload})
        await audit_log(
            "commission.update",
            user,
            request,
            {"commission_id": cid, "changed_fields": sorted(payload.keys())},
        )
    return await db.commissions.find_one({"id": cid}, {"_id": 0})

@api.post("/commissions/mark_paid")
async def mark_paid(payload: dict, request: Request, user: dict = Depends(require_admin)):
    ids = payload.get("ids", [])
    result = await db.commissions.update_many(
        {"id": {"$in": ids}},
        {"$set": {"paid": True, "paid_at": now_iso(), "paid_by": user["id"]}},
    )
    await audit_log(
        "commission.mark_paid",
        user,
        request,
        {"count": result.matched_count},
    )
    return {"ok": True}

# ---------- Settings ----------
@api.get("/settings")
async def get_settings(user: dict = Depends(get_current_user)):
    doc = await db.settings.find_one({"id": "singleton"}, {"_id": 0})
    if not doc:
        s = Settings().model_dump()
        await db.settings.insert_one(s)
        return strip_mongo(s)
    if doc.get("address") == LEGACY_DEFAULT_DEPOT_ADDRESS:
        await db.settings.update_one({"id": "singleton"}, {"$set": {"address": DEFAULT_DEPOT_ADDRESS}})
        doc["address"] = DEFAULT_DEPOT_ADDRESS
    if user.get("role") == "visualizador":
        doc = {**doc, "pix_key": ""}
    return doc

@api.put("/settings")
async def update_settings(payload: dict, request: Request, user: dict = Depends(get_current_user)):
    appearance_fields = {"background_color", "panel_color", "theme", "dashboard_preferences", "screensaver"}
    allowed_fields = (set(Settings.model_fields) - {"id"}) | appearance_fields
    payload = {key: value for key, value in payload.items() if key in allowed_fields}
    if user.get("role") == "visualizador" and set(payload) & appearance_fields:
        # Aparência e balões do dashboard são do sistema inteiro e a tela
        # nem mostra a categoria para visualizador; pela API também não.
        raise HTTPException(403, "Somente administradores e vendedores podem alterar a aparência")
    if user.get("role") != "admin":
        unauthorized = set(payload) - appearance_fields
        if unauthorized:
            raise HTTPException(403, "Somente administradores podem alterar os dados da loja")
    text_fields = {
        "store_name", "store_subtitle", "store_full_name", "cnpj", "phone",
        "instagram", "address", "pix_key", "print_header_html", "print_footer_text",
    }
    for field in text_fields & set(payload):
        if not isinstance(payload[field], str) or len(payload[field]) > 500:
            raise HTTPException(400, f"Campo inválido: {field}")
    for field in ("background_color", "panel_color"):
        if field in payload:
            if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(payload[field])):
                raise HTTPException(400, "Cor inválida; use o formato #RRGGBB")
            payload[field] = str(payload[field]).upper()
    if "theme" in payload:
        # Uma fonte da verdade por cor: só chaves conhecidas, cores em
        # #RRGGBB e fontes da lista que a tela oferece. Chave desconhecida
        # é descartada; valor inválido é recusado em vez de gravado cru.
        theme = payload["theme"]
        if not isinstance(theme, dict):
            raise HTTPException(400, "Tema inválido")
        theme_color_keys = {
            "title_color", "text_color", "muted_text_color", "border_color",
            "input_bg", "input_text", "primary_color", "button_text",
            "accent_color", "chip_color", "card_header_bg", "card_header_text",
            "sidebar_color", "sidebar_text", "card_header_gradient_start",
            "card_header_gradient_middle", "card_header_gradient_end",
        }
        theme_fonts = {
            "font_head": {"Oswald", "Bebas Neue", "Barlow Condensed", "Teko", "Black Ops One", "Saira Stencil One", "Rajdhani", "Roboto Condensed", "Archivo"},
            "font_body": {"Barlow", "IBM Plex Sans", "Source Sans 3", "Nunito Sans", "Roboto Condensed", "Archivo", "Rajdhani"},
        }
        normalized_theme = {}
        for key, value in theme.items():
            if key in theme_color_keys:
                if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(value)):
                    raise HTTPException(400, "Cor inválida; use o formato #RRGGBB")
                normalized_theme[key] = str(value).upper()
            elif key in theme_fonts:
                if value not in theme_fonts[key]:
                    raise HTTPException(400, "Fonte inválida")
                normalized_theme[key] = value
            elif key == "card_header_metallic":
                if not isinstance(value, bool):
                    raise HTTPException(400, "Tema inválido")
                normalized_theme[key] = value
        # Tema parcial mescla com o vigente em vez de apagar as demais cores.
        current = await db.settings.find_one({"id": "singleton"}, {"_id": 0, "theme": 1})
        payload["theme"] = {
            **((current or {}).get("theme") or {}),
            **normalized_theme,
        }
    if "screensaver" in payload:
        # Protetor de tela da Aparência: ligado/desligado + tempo de
        # inatividade entre as opções que a tela oferece.
        screensaver = payload["screensaver"]
        if not isinstance(screensaver, dict):
            raise HTTPException(400, "Protetor de tela inválido")
        enabled = screensaver.get("enabled", True)
        minutes = screensaver.get("minutes", 5)
        if not isinstance(enabled, bool) or isinstance(minutes, bool) or minutes not in (1, 2, 5, 10, 15, 30):
            raise HTTPException(400, "Protetor de tela inválido")
        payload["screensaver"] = {"enabled": enabled, "minutes": minutes}
    if "dashboard_preferences" in payload:
        # Seleção e ordem dos balões: só chaves conhecidas e tipos que a
        # tela sabe aplicar. Antes qualquer valor era gravado cru (ordem
        # duplicada, visibilidade não booleana, posição fora da grade) e
        # a tela ignorava ou quebrava a ordem ao recarregar.
        preferences = payload["dashboard_preferences"]
        if not isinstance(preferences, dict):
            raise HTTPException(400, "Preferências do dashboard inválidas")
        invalid = HTTPException(400, "Preferências do dashboard inválidas")
        normalized = {}
        if "visibility" in preferences:
            visibility = preferences["visibility"]
            if not isinstance(visibility, dict) or any(
                not isinstance(key, str) or not isinstance(value, bool)
                for key, value in visibility.items()
            ):
                raise invalid
            normalized["visibility"] = visibility
        if "order" in preferences:
            order = preferences["order"]
            if not isinstance(order, list) or len(order) > 200 or any(
                not isinstance(item, str) or not item or len(item) > 200
                for item in order
            ):
                raise invalid
            normalized["order"] = list(dict.fromkeys(order))
        if "grid_positions" in preferences:
            positions = preferences["grid_positions"]
            if not isinstance(positions, dict):
                raise invalid
            normalized_positions = {}
            for key, position in positions.items():
                if not isinstance(key, str) or not isinstance(position, dict):
                    raise invalid
                row, column = position.get("row"), position.get("column")
                if (
                    isinstance(row, bool) or not isinstance(row, int) or not 1 <= row <= 200
                    or isinstance(column, bool) or not isinstance(column, int) or not 1 <= column <= 4
                ):
                    raise invalid
                normalized_positions[key] = {"row": row, "column": column}
            normalized["grid_positions"] = normalized_positions
        for key in ("card_text_customized", "show_announcements"):
            if key in preferences:
                if not isinstance(preferences[key], bool):
                    raise invalid
                normalized[key] = preferences[key]
        if "chart_type" in preferences:
            if preferences["chart_type"] not in ("linha", "barras"):
                raise invalid
            normalized["chart_type"] = preferences["chart_type"]
        if "chart_days" in preferences:
            if preferences["chart_days"] not in (7, 14, 30):
                raise invalid
            normalized["chart_days"] = preferences["chart_days"]
        if "colors" in preferences:
            colors = preferences["colors"]
            if not isinstance(colors, dict):
                raise invalid
            card_text = colors.get("card_text")
            if card_text is not None and not re.fullmatch(r"#[0-9a-fA-F]{6}", str(card_text)):
                raise HTTPException(400, "Cor inválida; use o formato #RRGGBB")
            # Só o texto dos cartões é cor própria do dashboard; as demais
            # cores vêm da Aparência e não ficam gravadas em duplicidade.
            normalized["colors"] = {"card_text": str(card_text).upper()} if card_text else {}
        # Preferência parcial mescla com a vigente em vez de apagar o
        # resto da seleção/ordem.
        current = await db.settings.find_one(
            {"id": "singleton"}, {"_id": 0, "dashboard_preferences": 1}
        )
        current_preferences = (current or {}).get("dashboard_preferences")
        payload["dashboard_preferences"] = {
            **(current_preferences if isinstance(current_preferences, dict) else {}),
            **normalized,
        }
    if "fuel_prices" in payload:
        prices = payload["fuel_prices"]
        if not isinstance(prices, dict) or any(fuel not in FUEL_TYPES for fuel in prices):
            raise HTTPException(400, "Valores médios de combustível inválidos")
        if any(isinstance(price, bool) for price in prices.values()):
            raise HTTPException(400, "Informe um preço válido para cada combustível")
        try:
            normalized_prices = {fuel: float(price) for fuel, price in prices.items()}
        except (TypeError, ValueError):
            raise HTTPException(400, "Informe um preço válido para cada combustível")
        if any(
            not math.isfinite(price) or price < 0 or price > 100
            for price in normalized_prices.values()
        ):
            raise HTTPException(400, "Os preços dos combustíveis devem ficar entre R$ 0 e R$ 100")
        # Parcial mescla com os preços atuais em vez de apagar os demais.
        current = await db.settings.find_one({"id": "singleton"}, {"_id": 0, "fuel_prices": 1})
        payload["fuel_prices"] = {
            **DEFAULT_FUEL_PRICES,
            **((current or {}).get("fuel_prices") or {}),
            **normalized_prices,
        }
    changed_fields = sorted(payload.keys())
    payload["id"] = "singleton"
    await db.settings.update_one({"id": "singleton"}, {"$set": payload}, upsert=True)
    await audit_log("settings.update", user, request, {"changed_fields": changed_fields})
    doc = await db.settings.find_one({"id": "singleton"}, {"_id": 0})
    if user.get("role") == "visualizador" and doc:
        doc = {**doc, "pix_key": ""}
    return doc

def _google_frontend_redirect(result: str):
    frontend_url = os.environ.get("FRONTEND_URL", "").strip().rstrip("/")
    if not frontend_url:
        origins = [
            origin.strip().rstrip("/")
            for origin in os.environ.get("CORS_ORIGINS", "").split(",")
            if origin.strip() and origin.strip() != "*"
        ]
        frontend_url = origins[0] if origins else OFFICIAL_FRONTEND_ORIGIN
    if not frontend_url:
        raise HTTPException(503, "Configure FRONTEND_URL para concluir a conexão Google")
    return RedirectResponse(f"{frontend_url}/configuracoes?google_calendar={result}")

async def _sync_google_calendar():
    if google_configuration_missing():
        raise RuntimeError("A conexão Google Agenda ainda não está configurada no servidor")
    async with _google_calendar_sync_lock:
        integration = await db.google_calendar_integrations.find_one({"_id": "primary"})
        if not integration or not integration.get("encrypted_token"):
            raise RuntimeError("Conecte uma conta Google Agenda antes de sincronizar")
        token = decrypt_token(integration["encrypted_token"])
        dashboard_events = await db.dashboard_events.find({}, {"_id": 0}).to_list(5000)
        expenses = await db.expenses.find(
            {"type": "MANUTENCAO"}, {"_id": 0}
        ).to_list(5000)
        orders = await db.orders.find({}, {"_id": 0}).to_list(5000)
        events = build_calendar_events(dashboard_events, expenses, orders)
        mappings = {
            document["_id"]: document
            async for document in db.google_calendar_event_mappings.find({})
        }
        refreshed_token, updated_mappings = await asyncio.to_thread(
            sync_calendar, token, events, mappings
        )
        for source_key, mapping in updated_mappings.items():
            await db.google_calendar_event_mappings.update_one(
                {"_id": source_key},
                {"$set": {
                    "event_id": mapping["event_id"],
                    "event_hash": mapping["event_hash"],
                    "updated_at": now_iso(),
                }},
                upsert=True,
            )
        stale_keys = [key for key in mappings if key not in updated_mappings]
        if stale_keys:
            await db.google_calendar_event_mappings.delete_many({"_id": {"$in": stale_keys}})
        sync_time = now_iso()
        await db.google_calendar_integrations.update_one(
            {"_id": "primary"},
            {"$set": {
                "encrypted_token": encrypt_token(refreshed_token),
                "last_sync_at": sync_time,
                "last_error": "",
            }},
        )
        return {"synced_events": len(updated_mappings), "last_sync_at": sync_time}

@api.get("/integrations/google-calendar/status")
async def google_calendar_status(user: dict = Depends(require_admin)):
    integration = await db.google_calendar_integrations.find_one({"_id": "primary"})
    return {
        "configured": not google_configuration_missing(),
        "missing_configuration": google_configuration_missing(),
        "connected": bool(integration and integration.get("encrypted_token")),
        "email": integration.get("email", "") if integration else "",
        "last_sync_at": integration.get("last_sync_at") if integration else None,
        "last_error": integration.get("last_error", "") if integration else "",
    }

@api.post("/integrations/google-calendar/connect")
async def google_calendar_connect(user: dict = Depends(require_admin)):
    missing = google_configuration_missing()
    if missing:
        raise HTTPException(503, f"Configuração do Google Agenda ausente no servidor: {', '.join(missing)}")
    state = secrets.token_urlsafe(32)
    await db.google_calendar_oauth_states.insert_one({
        "_id": state,
        "user_id": user["id"],
        "expires_at": datetime.now(timezone.utc) + timedelta(minutes=10),
    })
    return {"authorization_url": oauth_authorization_url(state)}

@api.get("/integrations/google-calendar/callback", include_in_schema=False)
async def google_calendar_callback(request: Request):
    state = request.query_params.get("state", "")
    state_document = await db.google_calendar_oauth_states.find_one_and_delete({"_id": state}) if state else None
    valid_state = state_document and state_document.get("expires_at")
    if valid_state:
        expiry = state_document["expires_at"]
        if expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=timezone.utc)
        valid_state = expiry > datetime.now(timezone.utc)
    if not valid_state:
        return _google_frontend_redirect("error")
    admin = await db.users.find_one(
        {"id": state_document["user_id"], "role": "admin"},
        {"_id": 1},
    )
    if not admin:
        return _google_frontend_redirect("error")
    if request.query_params.get("error"):
        return _google_frontend_redirect("error")
    code = request.query_params.get("code")
    if not code:
        return _google_frontend_redirect("error")
    try:
        previous = await db.google_calendar_integrations.find_one({"_id": "primary"})
        previous_token = decrypt_token(previous["encrypted_token"]) if previous and previous.get("encrypted_token") else None
        token = await asyncio.to_thread(exchange_code, code, previous_token)
        email = await asyncio.to_thread(google_account_email, token)
        if previous and previous.get("email", "").lower() != email.lower():
            await db.google_calendar_event_mappings.delete_many({})
        await db.google_calendar_integrations.update_one(
            {"_id": "primary"},
            {"$set": {
                "email": email,
                "encrypted_token": encrypt_token(token),
                "connected_at": now_iso(),
                "last_error": "",
            }},
            upsert=True,
        )
        await db.google_calendar_integrations.update_one(
            {"_id": "primary"}, {"$unset": {"disconnected_at": ""}}
        )
        try:
            await _sync_google_calendar()
        except (RuntimeError, ValueError, PermissionError, OSError, RequestException) as error:
            await db.google_calendar_integrations.update_one(
                {"_id": "primary"}, {"$set": {"last_error": str(error)}}
            )
            logging.exception("Google Agenda conectado, mas a sincronização inicial falhou")
        return _google_frontend_redirect("connected")
    except (ValueError, PermissionError, OSError, RequestException):
        logging.exception("Falha ao concluir a conexão com Google Agenda")
        return _google_frontend_redirect("error")

@api.post("/integrations/google-calendar/sync")
async def google_calendar_sync(user: dict = Depends(require_admin)):
    try:
        return await _sync_google_calendar()
    except (RuntimeError, ValueError, PermissionError, OSError, RequestException) as error:
        await db.google_calendar_integrations.update_one(
            {"_id": "primary"}, {"$set": {"last_error": str(error)}}
        )
        logging.exception("Falha na sincronização manual do Google Agenda")
        raise HTTPException(502, str(error)) from error

@api.delete("/integrations/google-calendar/disconnect")
async def google_calendar_disconnect(user: dict = Depends(require_admin)):
    await db.google_calendar_integrations.update_one(
        {"_id": "primary"},
        {"$unset": {"encrypted_token": ""}, "$set": {
            "disconnected_at": now_iso(),
            "last_error": "",
        }},
    )
    return {"disconnected": True}

async def _push_preferences(user_id):
    document = await db.push_preferences.find_one({"_id": user_id}, {"_id": 0})
    return normalize_preferences((document or {}).get("preferences"))


@api.get("/notifications/push/status")
async def push_notification_status(
    endpoint: Optional[str] = Query(default=None, max_length=2048),
    user: dict = Depends(get_current_user),
):
    subscription_id = hashlib.sha256(endpoint.encode()).hexdigest() if endpoint else None
    missing = push_configuration_missing()
    return {
        "configured": not missing,
        # Só os nomes das variáveis pendentes, nunca os valores.
        "missing_configuration": missing,
        "subscribed": bool(subscription_id and await db.push_subscriptions.find_one({
            "_id": subscription_id, "user_id": user["id"],
        })),
        "subscriptions": await db.push_subscriptions.count_documents({"user_id": user["id"]}),
        "preferences": await _push_preferences(user["id"]),
        "types": [
            {"id": event_type, **details}
            for event_type, details in NOTIFICATION_TYPES.items()
        ],
    }


@api.put("/notifications/push/preferences")
async def update_push_preferences(payload: dict, user: dict = Depends(get_current_user)):
    if not isinstance(payload, dict):
        raise HTTPException(400, "Informe as preferências de notificação")
    unknown = set(payload) - set(NOTIFICATION_TYPES)
    if unknown:
        raise HTTPException(400, f"Tipo de notificação desconhecido: {', '.join(sorted(unknown))}")
    if any(not isinstance(value, bool) for value in payload.values()):
        raise HTTPException(400, "Cada preferência deve ser ligada ou desligada")
    preferences = normalize_preferences({**await _push_preferences(user["id"]), **payload})
    await db.push_preferences.update_one(
        {"_id": user["id"]},
        {"$set": {"preferences": preferences, "updated_at": now_iso()}},
        upsert=True,
    )
    return {"preferences": preferences}


@api.post("/notifications/push/test")
async def test_push_notification(user: dict = Depends(get_current_user)):
    if push_configuration_missing():
        raise HTTPException(503, "Notificações push não configuradas no servidor")
    if not await db.push_subscriptions.count_documents({"user_id": user["id"]}):
        raise HTTPException(400, "Ative as notificações neste navegador antes de testar")
    sent = await _send_push_notifications(
        [{
            "id": f"test:{user['id']}:{int(datetime.now(timezone.utc).timestamp() // 60)}",
            "type": "test",
            "title": "LOKAL MILITAR",
            "body": "Notificação de teste: os avisos estão funcionando neste aparelho.",
            "url": "/configuracoes",
        }],
        only_user_id=user["id"],
        ignore_preferences=True,
    )
    if not sent:
        raise HTTPException(502, "O serviço de push não aceitou o teste; reative as notificações neste navegador")
    return {"sent": sent}

@api.get("/notifications/push/public-key")
async def push_notification_public_key(user: dict = Depends(get_current_user)):
    missing = push_configuration_missing()
    if missing:
        raise HTTPException(503, f"Notificações push não configuradas no servidor: {', '.join(missing)}")
    return {"public_key": os.environ["WEB_PUSH_VAPID_PUBLIC_KEY"]}

@api.post("/notifications/push/subscribe")
async def subscribe_push_notifications(
    payload: PushSubscriptionInput,
    user: dict = Depends(get_current_user),
):
    if push_configuration_missing():
        raise HTTPException(503, "Notificações push não configuradas no servidor")
    endpoint = urlsplit(payload.endpoint)
    hostname = (endpoint.hostname or "").lower()
    trusted_push_hosts = (
        hostname == "fcm.googleapis.com"
        or hostname.endswith(".push.services.mozilla.com")
        or hostname.endswith(".push.apple.com")
        or hostname.endswith(".notify.windows.com")
    )
    if endpoint.scheme != "https" or not trusted_push_hosts:
        raise HTTPException(400, "O endpoint de notificação não pertence a um serviço push compatível")
    subscription_id = hashlib.sha256(payload.endpoint.encode()).hexdigest()
    await db.push_subscriptions.update_one(
        {"_id": subscription_id},
        {"$set": {
            "user_id": user["id"],
            "subscription": payload.model_dump(),
            "updated_at": now_iso(),
        }},
        upsert=True,
    )
    return {"subscribed": True}

@api.delete("/notifications/push/subscribe")
async def unsubscribe_push_notifications(
    payload: PushSubscriptionInput,
    user: dict = Depends(get_current_user),
):
    subscription_id = hashlib.sha256(payload.endpoint.encode()).hexdigest()
    await db.push_subscriptions.delete_one({"_id": subscription_id, "user_id": user["id"]})
    return {"subscribed": False}

def _custom_notice_out(document):
    return {
        key: document.get(key)
        for key in (
            "id", "title", "message", "time", "repeat", "weekdays", "date",
            "enabled", "last_run_at", "created_at", "updated_at",
        )
    }


@api.get("/notifications/custom")
async def list_custom_notices(user: dict = Depends(get_current_user)):
    """Avisos personalizados do próprio usuário (só ele recebe)."""
    documents = await db.custom_notices.find(
        {"owner_id": user["id"]}, {"_id": 0}
    ).sort([("time", 1), ("created_at", 1)]).to_list(200)
    return [_custom_notice_out(document) for document in documents]


@api.post("/notifications/custom")
async def create_custom_notice(
    payload: CustomNoticeInput, user: dict = Depends(get_current_user)
):
    try:
        normalized = normalize_custom_notice(payload.model_dump())
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    if await db.custom_notices.count_documents({"owner_id": user["id"]}) >= 50:
        raise HTTPException(400, "Limite de 50 avisos personalizados por usuário")
    document = {
        "id": new_id(),
        "owner_id": user["id"],
        **normalized,
        "last_run_key": None,
        "last_run_at": None,
        "schedule_updated_at": now_iso(),
        "created_at": now_iso(),
        "updated_at": now_iso(),
    }
    await db.custom_notices.insert_one(document)
    return _custom_notice_out(document)


@api.put("/notifications/custom/{notice_id}")
async def update_custom_notice(
    notice_id: str,
    payload: CustomNoticeInput,
    user: dict = Depends(get_current_user),
):
    existing = await db.custom_notices.find_one(
        {"id": notice_id, "owner_id": user["id"]}, {"_id": 0}
    )
    if not existing:
        raise HTTPException(404, "Aviso não encontrado")
    try:
        normalized = normalize_custom_notice(payload.model_dump())
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    schedule_changed = any(
        existing.get(field) != normalized[field]
        for field in ("time", "repeat", "weekdays", "date")
    )
    updates = {**normalized, "updated_at": now_iso()}
    if schedule_changed:
        # Reagendar para um horário que já passou hoje não dispara na
        # hora da edição; vale da próxima ocorrência.
        updates["schedule_updated_at"] = now_iso()
    await db.custom_notices.update_one(
        {"id": notice_id, "owner_id": user["id"]}, {"$set": updates}
    )
    document = await db.custom_notices.find_one(
        {"id": notice_id, "owner_id": user["id"]}, {"_id": 0}
    )
    return _custom_notice_out(document)


@api.delete("/notifications/custom/{notice_id}")
async def delete_custom_notice(
    notice_id: str, user: dict = Depends(get_current_user)
):
    result = await db.custom_notices.delete_one(
        {"id": notice_id, "owner_id": user["id"]}
    )
    if not result.deleted_count:
        raise HTTPException(404, "Aviso não encontrado")
    return {"deleted": True}

@api.get("/dashboard/events")
async def list_dashboard_events(user: dict = Depends(get_current_user)):
    return await db.dashboard_events.find({}, {"_id": 0}).sort(
        [("event_date", -1), ("created_at", -1)]
    ).to_list(500)

@api.post("/dashboard/events")
async def create_dashboard_event(payload: DashboardEventCreate, user: dict = Depends(get_current_user)):
    title = payload.title.strip()
    if not title:
        raise HTTPException(400, "Informe o título do evento")
    try:
        datetime.strptime(payload.event_date, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(400, "Informe uma data válida") from exc
    doc = {
        "id": new_id(),
        "title": title,
        "description": payload.description.strip(),
        "event_date": payload.event_date,
        "archived": False,
        "created_at": now_iso(),
        "created_by": user.get("name", ""),
    }
    await db.dashboard_events.insert_one(doc)
    return strip_mongo(doc)

@api.patch("/dashboard/events/{event_id}")
async def archive_dashboard_event(
    event_id: str,
    payload: DashboardEventArchive,
    user: dict = Depends(get_current_user),
):
    if not payload.archived and user.get("role") != "admin":
        raise HTTPException(403, "Somente administradores podem restaurar anotações")
    result = await db.dashboard_events.update_one(
        {"id": event_id},
        {"$set": {"archived": payload.archived}},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Evento não encontrado")
    return await db.dashboard_events.find_one({"id": event_id}, {"_id": 0})

@api.delete("/dashboard/events/{event_id}")
async def delete_dashboard_event(event_id: str, user: dict = Depends(require_admin)):
    result = await db.dashboard_events.delete_one({"id": event_id})
    if result.deleted_count == 0:
        raise HTTPException(404, "Evento não encontrado")
    return {"deleted": result.deleted_count}

@api.get("/dashboard/pending")
async def dashboard_pending(user: dict = Depends(get_current_user)):
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    soon = today + timedelta(days=30)
    events, orders, maintenance, products = await asyncio.gather(
        db.dashboard_events.find({"archived": {"$ne": True}}, {"_id": 0}).to_list(500),
        db.orders.find(
            {"status": {"$nin": ["Entregue", "Retirado", "Cancelado"]}},
            {"_id": 0, "id": 1, "number": 1, "status": 1, "customer_name": 1, "expected_date": 1},
        ).to_list(1000),
        db.expenses.find(
            {"type": "MANUTENCAO", "next_review_date": {"$exists": True, "$nin": [None, ""]}},
            {"_id": 0, "id": 1, "description": 1, "vehicle_model": 1, "plate": 1, "next_review_date": 1},
        ).to_list(1000),
        db.products.find(
            {},
            {"_id": 0, "id": 1, "name": 1, "sizes": 1, "linked_ids": 1},
        ).to_list(5000),
    )
    items = []
    for event in events:
        items.append({
            "id": f"event:{event['id']}",
            "type": "anotacao",
            "title": event.get("title") or "Anotação",
            "body": event.get("description") or "",
            "date": event.get("event_date") or "",
            "url": "/",
        })
    for order in orders:
        expected_date = str(order.get("expected_date") or "")[:10]
        is_scheduled = bool(expected_date and expected_date >= today.isoformat())
        items.append({
            "id": f"order:{order['id']}",
            "type": "pedido",
            "title": f"Pedido #{order.get('number', '')} {'agendado' if is_scheduled else 'em aberto'}",
            "body": " · ".join(filter(None, (order.get("customer_name"), order.get("status")))),
            "date": expected_date,
            "url": "/pedidos",
        })
    for service in maintenance:
        review_date = str(service.get("next_review_date") or "")[:10]
        try:
            parsed_date = datetime.strptime(review_date, "%Y-%m-%d").date()
        except ValueError:
            continue
        if parsed_date > soon:
            continue
        vehicle = " · ".join(filter(None, (service.get("vehicle_model"), service.get("plate"))))
        items.append({
            "id": f"maintenance:{service['id']}",
            "type": "manutencao",
            "title": "Manutenção vencida" if parsed_date < today else "Manutenção programada",
            "body": " · ".join(filter(None, (service.get("description"), vehicle))),
            "date": review_date,
            "url": "/manutencao",
        })
    products_by_id = {product["id"]: product for product in products}
    mountable_product_ids = set()
    for product in products:
        component_ids = product.get("linked_ids") or []
        if not component_ids:
            continue
        component_counts = {}
        for component_id in component_ids:
            component_counts[component_id] = component_counts.get(component_id, 0) + 1
        components = [products_by_id.get(component_id) for component_id in component_counts]
        if any(component is None for component in components):
            continue
        for size in product.get("sizes", []):
            size_name = size.get("size")
            component_availability = []
            for component_id, required_quantity in component_counts.items():
                component = products_by_id[component_id]
                component_size = next(
                    (entry for entry in component.get("sizes", []) if entry.get("size") == size_name),
                    None,
                )
                if component_size is None:
                    component_availability.append(0)
                    continue
                component_availability.append(
                    math.floor(float(component_size.get("stock") or 0) / required_quantity)
                )
            mountable_quantity = min(component_availability, default=0)
            if mountable_quantity <= 0:
                continue
            mountable_product_ids.add(product["id"])
    if mountable_product_ids:
        mountable_count = len(mountable_product_ids)
        items.append({
            "id": "assembly:available",
            "type": "montagem",
            "title": (
                f"{mountable_count} produto disponível para montagem"
                if mountable_count == 1
                else f"{mountable_count} produtos disponíveis para montagem"
            ),
            "body": "Acesse para consultar os tamanhos e as quantidades disponíveis.",
            "date": "",
            "url": "/produtos?montaveis=1",
        })
    items.sort(key=lambda item: (item["date"] or "9999-12-31", item["type"], item["title"]))
    item_ids = [item["id"] for item in items]
    archived_items = await db.dashboard_pending_archives.find(
        {"user_id": user["id"], "item_id": {"$in": item_ids}},
        {"_id": 0, "item_id": 1},
    ).to_list(len(item_ids)) if item_ids else []
    archived_ids = {item["item_id"] for item in archived_items}
    items = [item for item in items if item["id"] not in archived_ids]
    return {"items": items}

@api.post("/dashboard/pending/{pending_id}/archive")
async def archive_dashboard_pending(
    pending_id: str,
    user: dict = Depends(get_current_user),
):
    if not pending_id.startswith(("event:", "order:", "maintenance:", "assembly:")):
        raise HTTPException(400, "Pendência inválida")
    if pending_id.startswith("event:"):
        result = await db.dashboard_events.update_one(
            {"id": pending_id.removeprefix("event:")},
            {"$set": {"archived": True}},
        )
        if result.matched_count == 0:
            raise HTTPException(404, "Anotação não encontrada")
    archive_id = hashlib.sha256(f"{user['id']}:{pending_id}".encode()).hexdigest()
    await db.dashboard_pending_archives.update_one(
        {"_id": archive_id},
        {"$setOnInsert": {
            "user_id": user["id"],
            "item_id": pending_id,
            "archived_at": now_iso(),
        }},
        upsert=True,
    )
    return {"archived": True}

async def _delete_count(collection_name: str, query: Optional[dict] = None) -> int:
    result = await db[collection_name].delete_many(query or {})
    return result.deleted_count

async def _data_reset_counts() -> dict:
    order_ids = [
        order["id"] for order in await db.orders.find({}, {"_id": 0, "id": 1}).to_list(None)
    ]
    return {
        "orders": await db.orders.count_documents({}),
        "commissions": await db.commissions.count_documents({}),
        "order_stock_movements": await db.stock_movements.count_documents({"order_id": {"$exists": True, "$ne": None}}),
        "order_trips": await db.expenses.count_documents({"order_id": {"$exists": True, "$ne": None}}),
        "products": await db.products.count_documents({}),
        "categories": await db.categories.count_documents({}),
        "size_grids": await db.size_grids.count_documents({}),
        "stock_movements": await db.stock_movements.count_documents({}),
        "customers": await db.customers.count_documents({}),
        "suppliers": await db.suppliers.count_documents({}),
        "vehicles": await db.vehicles.count_documents({}),
        "expenses": await db.expenses.count_documents({}),
        "vendors": await db.vendors.count_documents({}),
        "day_closures": await db.day_closures.count_documents({}),
        "dashboard_events": await db.dashboard_events.count_documents({}),
        "dashboard_pending_archives": await db.dashboard_pending_archives.count_documents({}),
        "order_ids": order_ids,
    }

@api.get("/settings/data-reset/options")
async def data_reset_options(user: dict = Depends(require_admin)):
    counts = await _data_reset_counts()
    return {
        "preserved": ["users", "settings", "backups"],
        "groups": [
            {"id": "orders", "label": RESET_GROUPS["orders"], "count": counts["orders"]},
            {
                "id": "inventory",
                "label": RESET_GROUPS["inventory"],
                "count": counts["products"] + counts["categories"] + counts["size_grids"] + counts["stock_movements"],
            },
            {"id": "customers", "label": RESET_GROUPS["customers"], "count": counts["customers"]},
            {"id": "suppliers", "label": RESET_GROUPS["suppliers"], "count": counts["suppliers"]},
            {"id": "vehicles", "label": RESET_GROUPS["vehicles"], "count": counts["vehicles"]},
            {"id": "expenses", "label": RESET_GROUPS["expenses"], "count": counts["expenses"]},
            {"id": "vendors", "label": RESET_GROUPS["vendors"], "count": counts["vendors"]},
            {"id": "day_closures", "label": RESET_GROUPS["day_closures"], "count": counts["day_closures"]},
            {
                "id": "dashboard_events",
                "label": RESET_GROUPS["dashboard_events"],
                "count": counts["dashboard_events"] + counts["dashboard_pending_archives"],
            },
        ],
    }

@api.post("/settings/data-reset")
async def reset_data(payload: DataResetInput, request: Request, user: dict = Depends(require_admin)):
    selected = set(payload.groups)
    if not selected or selected - {*RESET_GROUPS}:
        raise HTTPException(400, "Selecione pelo menos um grupo válido para apagar")

    deleted = {}
    counts = await _data_reset_counts()
    order_ids = counts.pop("order_ids")
    if "orders" in selected:
        deleted["orders"] = await _delete_count("orders")
        deleted["commissions"] = await _delete_count("commissions")
        deleted["stock_movements_for_orders"] = await _delete_count(
            "stock_movements", {"order_id": {"$in": order_ids}}
        ) if order_ids else 0
        deleted["trips_for_orders"] = await _delete_count(
            "expenses", {"order_id": {"$in": order_ids}}
        ) if order_ids else 0
        await db.counters.delete_one({"_id": "orders"})

    if "inventory" in selected:
        for collection in ("products", "categories", "size_grids", "stock_movements", "stock_operations"):
            deleted[collection] = await _delete_count(collection)
    elif "orders" in selected:
        deleted["stock_movements_for_orders"] = counts["order_stock_movements"]

    for group, collection in (
        ("customers", "customers"),
        ("suppliers", "suppliers"),
        ("vehicles", "vehicles"),
        ("vendors", "vendors"),
        ("day_closures", "day_closures"),
        ("dashboard_events", "dashboard_events"),
    ):
        if group in selected:
            if group == "vendors":
                await db.users.update_many({"vendor_id": {"$exists": True}}, {"$set": {"vendor_id": None}})
            if group == "dashboard_events":
                deleted["dashboard_pending_archives"] = await _delete_count("dashboard_pending_archives")
            deleted[collection] = await _delete_count(collection)

    if "expenses" in selected:
        deleted["expenses"] = await _delete_count("expenses")
    elif "orders" in selected:
        deleted["trips_for_orders"] = counts["order_trips"]

    if selected & {"orders", "expenses"}:
        # Ciclo de pagamento referencia despesas/comissões apagadas;
        # sem apagar, ele bloqueia o próximo fechamento com total fantasma.
        deleted["payment_cycles"] = await _delete_count("payment_cycles")
        for collection in ("expenses", "commissions"):
            await db[collection].update_many(
                {"payment_cycle_id": {"$exists": True}},
                {"$unset": {"payment_cycle_id": "", "payment_cycle_status": ""}},
            )

    await audit_log(
        "settings.data_reset",
        user,
        request,
        {"groups": sorted(selected), "deleted": deleted},
    )
    return {
        "deleted": deleted,
        "preserved": ["users", "settings", "backups"],
        "order_number_reset": "orders" in selected,
    }

# ---------- Dashboard summary ----------
def _business_date(value: Any) -> Optional[str]:
    if not value:
        return None
    raw = str(value)
    if len(raw) == 10:
        return raw
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=BUSINESS_TIMEZONE)
        return parsed.astimezone(BUSINESS_TIMEZONE).date().isoformat()
    except ValueError:
        return raw[:10]

async def _build_day_closure(day: str, user: dict, existing: Optional[dict] = None) -> dict:
    stock_movements = await db.stock_movements.find(
        {"stock_applied": {"$ne": False}}, _MOVEMENT_INTERNAL_FIELDS
    ).to_list(10000)
    expenses = await db.expenses.find({}, {"_id": 0}).to_list(5000)
    day_movements = [
        movement for movement in stock_movements
        if _business_date(movement.get("created_at")) == day
    ]
    day_expenses = [
        expense for expense in expenses
        if _business_date(expense.get("date")) == day
    ]
    related_order_ids = {
        movement.get("order_id") for movement in day_movements if movement.get("order_id")
    }
    related_order_ids.update(
        expense.get("order_id") for expense in day_expenses if expense.get("order_id")
    )
    orders = await db.orders.find({}, {"_id": 0}).to_list(5000)
    day_orders = [
        order for order in orders
        if (
            _business_date(order.get("created_at")) == day
            or _business_date(order.get("fulfilled_at")) == day
            or order.get("id") in related_order_ids
        )
    ]
    return {
        "id": (existing or {}).get("id") or new_id(),
        "date": day,
        "closed_at": (existing or {}).get("closed_at") or now_iso(),
        "closed_by": (existing or {}).get("closed_by")
        or user.get("name") or user.get("email") or "Administrador",
        "already_closed": bool(existing),
        "summary": {
            "orders_count": len(day_orders),
            "orders_total": money(sum(float(order.get("total") or 0) for order in day_orders)),
            "stock_movements_count": len(day_movements),
            "stock_out_quantity": sum(
                abs(float(movement.get("qty") or 0))
                for movement in day_movements
                if movement.get("kind") == "SAIDA"
            ),
            "stock_return_quantity": sum(
                abs(float(movement.get("qty") or 0))
                for movement in day_movements
                if movement.get("kind") == "ENTRADA" and movement.get("order_id")
            ),
            "expenses_count": len(day_expenses),
            "expenses_total": money(sum(
                float(expense.get("amount") or 0)
                + float(expense.get("fuel_cost") or 0)
                + float(expense.get("toll_cost") or 0)
                + float(expense.get("daily_allowance") or 0)
                for expense in day_expenses
            )),
        },
        "orders": day_orders,
        "stock_movements": day_movements,
        "expenses": day_expenses,
    }

async def _build_day_backup(day: str):
    collection_names = sorted(
        name for name in await db.list_collection_names()
        if name not in ("backups", "fs.files", "fs.chunks", "audit_logs", "auth_rate_limits")
    )
    filename = f"lokal-militar-backup-{day}.zip"
    archive_buffer = tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024, mode="w+b")
    try:
        with zipfile.ZipFile(archive_buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            manifest = {
                "created_at": now_iso(),
                "day": day,
                "format": "MongoDB Extended JSON",
                "collections": collection_names,
                "excluded_backup_storage": [
                    "backups", "fs.files", "fs.chunks", "audit_logs", "auth_rate_limits",
                ],
            }
            archive.writestr("manifest.json", json_util.dumps(manifest, ensure_ascii=False, indent=2))
            for collection_name in collection_names:
                with archive.open(f"data/{collection_name}.json", "w") as collection_file:
                    collection_file.write(b"[")
                    first_document = True
                    async for document in db[collection_name].find({}):
                        if not first_document:
                            collection_file.write(b",")
                        collection_file.write(json_util.dumps(document, ensure_ascii=False).encode("utf-8"))
                        first_document = False
                    collection_file.write(b"]")
        archive_buffer.seek(0)
        return archive_buffer, filename
    except Exception:
        archive_buffer.close()
        raise

@api.get("/dashboard/closures")
async def list_day_closures(user: dict = Depends(require_admin)):
    closures = await db.day_closures.find(
        {}, {"_id": 0, "date": 1, "closed_at": 1, "closed_by": 1, "summary": 1}
    ).sort("date", -1).to_list(1000)
    return closures

@api.get("/dashboard/closures/{day}")
async def get_day_closure(day: str, user: dict = Depends(require_admin)):
    closure = await db.day_closures.find_one({"date": day}, {"_id": 0})
    if not closure:
        raise HTTPException(404, "Fechamento não encontrado")
    refreshed = await _build_day_closure(day, user, closure)
    if closure.get("backup_id"):
        refreshed["backup_id"] = closure["backup_id"]
    await db.day_closures.update_one({"date": day}, {"$set": {
        "summary": refreshed["summary"],
        "orders": refreshed["orders"],
        "stock_movements": refreshed["stock_movements"],
        "expenses": refreshed["expenses"],
    }, "$unset": {"stock_reconciliation": ""}})
    return refreshed

@api.get("/dashboard/backups")
async def list_day_backups(user: dict = Depends(require_admin)):
    return await db.backups.find(
        {}, {"_id": 0, "gridfs_id": 0}
    ).sort("created_at", -1).to_list(1000)

@api.get("/dashboard/backups/export")
async def export_day_backup(request: Request, user: dict = Depends(require_admin)):
    day = datetime.now(BUSINESS_TIMEZONE).date().isoformat()
    archive_buffer, filename = await _build_day_backup(day)
    await audit_log("backup.export", user, request, {"day": day})
    return StreamingResponse(
        iter(lambda: archive_buffer.read(64 * 1024), b""),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        background=BackgroundTask(archive_buffer.close),
    )

@api.get("/dashboard/backups/{backup_id}")
async def download_day_backup(backup_id: str, request: Request, user: dict = Depends(require_admin)):
    backup = await db.backups.find_one({"id": backup_id}, {"_id": 0})
    if not backup:
        raise HTTPException(404, "Backup não encontrado")
    try:
        gridfs_id = ObjectId(backup["gridfs_id"])
        bucket = AsyncIOMotorGridFSBucket(db)
        archive = await bucket.open_download_stream(gridfs_id)
        content = await archive.read()
    except (KeyError, ValueError, NoFile):
        raise HTTPException(404, "Arquivo de backup não encontrado")
    await audit_log("backup.download", user, request, {"backup_id": backup_id})
    return StreamingResponse(
        io.BytesIO(content),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{backup["filename"]}"'},
    )

@api.delete("/dashboard/backups/{backup_id}")
async def delete_day_backup(backup_id: str, request: Request, user: dict = Depends(require_admin)):
    backup = await db.backups.find_one({"id": backup_id}, {"_id": 0})
    if not backup:
        raise HTTPException(404, "Backup não encontrado")
    try:
        gridfs_id = ObjectId(backup["gridfs_id"])
    except (KeyError, ValueError) as error:
        raise HTTPException(500, "O registro do backup contém um identificador de arquivo inválido") from error

    try:
        await AsyncIOMotorGridFSBucket(db).delete(gridfs_id)
    except NoFile:
        logger.warning("Arquivo GridFS ausente para backup %s; removendo o registro órfão.", backup_id)
    await db.backups.delete_one({"id": backup_id})
    await db.day_closures.update_many(
        {"backup_id": backup_id},
        {"$unset": {"backup_id": ""}},
    )
    await audit_log("backup.delete", user, request, {"backup_id": backup_id})
    return {"deleted": True}

def _read_backup_archive(backup_file) -> dict:
    max_uncompressed_size = 512 * 1024 * 1024
    try:
        with zipfile.ZipFile(backup_file) as archive:
            entries = archive.infolist()
            entry_names = [entry.filename for entry in entries]
            if len(entry_names) != len(set(entry_names)):
                raise ValueError("O arquivo contém caminhos duplicados")
            if sum(entry.file_size for entry in entries) > max_uncompressed_size:
                raise ValueError("O arquivo excede o limite de restauração")
            if "manifest.json" not in entry_names:
                raise ValueError("Manifesto ausente")

            if archive.getinfo("manifest.json").file_size > 1024 * 1024:
                raise ValueError("Manifesto muito grande")
            manifest = json_util.loads(archive.read("manifest.json"))
            collection_names = manifest.get("collections")
            if (
                manifest.get("format") != "MongoDB Extended JSON"
                or not isinstance(collection_names, list)
                or "settings" not in collection_names
                or "users" not in collection_names
            ):
                raise ValueError("Manifesto de backup inválido")
            if len(collection_names) != len(set(collection_names)):
                raise ValueError("Lista de coleções inválida")

            expected_entries = {"manifest.json"}
            for name in collection_names:
                if (
                    not isinstance(name, str)
                    or not name
                    or name.startswith("$")
                    or name.startswith("system.")
                    or "/" in name
                    or "\\" in name
                    or name in {"backups", "fs.files", "fs.chunks", "audit_logs", "auth_rate_limits"}
                ):
                    raise ValueError("Nome de coleção inválido")
                expected_entries.add(f"data/{name}.json")
            if set(entry_names) != expected_entries:
                raise ValueError("Arquivos do backup não correspondem ao manifesto")

            collections = {}
            for name in collection_names:
                documents = json_util.loads(archive.read(f"data/{name}.json"))
                if not isinstance(documents, list) or any(
                    not isinstance(item, dict) for item in documents
                ):
                    raise ValueError("Dados de coleção inválidos")
                collections[name] = documents
            if not any(
                isinstance(doc, dict) and doc.get("id") == "singleton"
                for doc in collections["settings"]
            ):
                raise ValueError("Configurações ausentes")
            users = collections["users"]
            if not users or not any(
                isinstance(doc, dict)
                and doc.get("role") == "admin"
                and doc.get("id")
                and doc.get("email")
                and doc.get("password_hash")
                for doc in users
            ):
                raise ValueError("Backup sem usuário administrador válido")
            return collections
    except (
        zipfile.BadZipFile,
        zlib.error,
        AttributeError,
        EOFError,
        KeyError,
        NotImplementedError,
        OSError,
        RuntimeError,
        TypeError,
        ValueError,
    ) as error:
        raise HTTPException(status_code=400, detail="Arquivo de backup inválido ou incompatível") from error


@api.post("/dashboard/backups/restore")
async def restore_day_backup(
    request: Request,
    backup_file: UploadFile = File(...),
    user: dict = Depends(require_admin),
):
    collections = _read_backup_archive(backup_file.file)
    existing_names = await db.list_collection_names()
    collection_names = (
        set(existing_names) | set(collections)
    ) - {
        "backups", "fs.files", "fs.chunks", "offline_idempotency",
        "audit_logs", "auth_rate_limits",
    }
    collection_names = {name for name in collection_names if not name.startswith("system.")}
    snapshot = {}

    try:
        for name in collection_names:
            snapshot[name] = await db[name].find({}).to_list(None)
        for name in collection_names:
            await db[name].delete_many({})
            documents = collections.get(name, [])
            if documents:
                await db[name].insert_many(documents)
    except Exception as error:
        logger.exception("Falha ao restaurar backup")
        try:
            for name, documents in snapshot.items():
                await db[name].delete_many({})
                if documents:
                    await db[name].insert_many(documents)
        except Exception:
            logger.exception("Falha ao reverter restauração parcial do backup")
            raise HTTPException(
                status_code=500,
                detail="Falha ao restaurar os dados e a reversão automática também falhou. Restaure a cópia preventiva salva antes da restauração.",
            ) from error
        raise HTTPException(
            status_code=500,
            detail="Falha ao restaurar os dados. Os dados anteriores foram revertidos automaticamente; tente novamente.",
        ) from error

    await audit_log(
        "backup.restore",
        user,
        request,
        {"collections": sorted(collections.keys())},
    )
    return {
        "message": "Backup restaurado com sucesso",
    }

@api.post("/dashboard/close-day")
async def close_dashboard_day(
    payload: Optional[DayClosureInput] = Body(default=None),
    user: dict = Depends(require_admin),
):
    day = datetime.now(BUSINESS_TIMEZONE).date().isoformat()
    existing = await db.day_closures.find_one({"date": day}, {"_id": 0})

    if payload:
        vehicle = await db.vehicles.find_one(
            {"id": payload.vehicle_id, "active": {"$ne": False}}, {"_id": 0}
        )
        if not vehicle:
            raise HTTPException(400, "Veículo não encontrado ou inativo")
        existing_mileage = await db.expenses.find_one(
            {"type": "VIAGEM", "day_close_date": day, "vehicle_id": vehicle["id"]},
            {"_id": 0},
        )
        if existing_mileage:
            if float(existing_mileage.get("odometer_km") or 0) != payload.current_km:
                raise HTTPException(409, "Já existe um registro de quilometragem para este veículo e dia")
            await db.vehicles.update_one(
                {"id": vehicle["id"], "current_km": {"$lt": payload.current_km}},
                {"$set": {"current_km": payload.current_km}},
            )
        else:
            previous_km = float(vehicle.get("current_km") or 0)
            if payload.current_km < previous_km:
                raise HTTPException(
                    400,
                    f"A quilometragem informada não pode ser menor que a registrada ({previous_km:g} km)",
                )
            trip = Expense(
                type="VIAGEM",
                description="Quilometragem fora das entregas",
                date=day,
                day_close_date=day,
                vehicle_id=vehicle["id"],
                vehicle_name=vehicle["name"],
                km=payload.current_km - previous_km,
                odometer_km=payload.current_km,
                route="Registro de quilometragem no fechamento do dia",
                avg_consumption=float(vehicle.get("avg_consumption") or 0),
            ).model_dump()
            trip = await _prepare_trip(trip)
            await db.expenses.insert_one(trip)
            await _change_vehicle_km(
                vehicle["id"], payload.current_km - previous_km, required=True
            )

    report = await _build_day_closure(day, user, existing)
    if existing and existing.get("backup_id"):
        report["backup_id"] = existing["backup_id"]
    if existing:
        await db.day_closures.update_one({"date": day}, {"$set": {
            "summary": report["summary"],
            "orders": report["orders"],
            "stock_movements": report["stock_movements"],
            "expenses": report["expenses"],
        }, "$unset": {"stock_reconciliation": ""}})
    else:
        try:
            await db.day_closures.insert_one(report.copy())
        except DuplicateKeyError:
            existing = await db.day_closures.find_one({"date": day}, {"_id": 0})
            if not existing:
                raise
            report = await _build_day_closure(day, user, existing)
            if existing.get("backup_id"):
                report["backup_id"] = existing["backup_id"]

    return report

@api.post("/dashboard/close-day/confirm")
async def confirm_dashboard_day_closure(user: dict = Depends(require_admin)):
    day = datetime.now(BUSINESS_TIMEZONE).date().isoformat()
    logout_epoch = new_id()
    result = await db.day_closures.update_one(
        {"date": day},
        {"$set": {
            "logout_epoch": logout_epoch,
            "logout_confirmed_at": now_iso(),
            "logout_confirmed_by": user.get("id"),
        }},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Fechamento do dia não encontrado")
    await db.auth_state.update_one(
        {"_id": "global"},
        {"$set": {"epoch": logout_epoch, "updated_at": now_iso()}},
        upsert=True,
    )
    return {"global_logout_done": True}

@api.get("/dashboard")
async def dashboard(user: dict = Depends(get_current_user), days: int = Query(7, ge=7, le=30)):
    now = datetime.now(BUSINESS_TIMEZONE)
    today = now.strftime("%Y-%m-%d")
    cur_month = now.strftime("%Y-%m")
    next_month = (now.replace(day=28) + timedelta(days=4)).replace(day=1).strftime("%Y-%m")
    soon = (now + timedelta(days=15)).strftime("%Y-%m-%d")
    chart_start = (now - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    products, categories, orders, customers, coms, exps = await asyncio.gather(
        db.products.find({}, {
            "_id": 0, "id": 1, "name": 1, "sku": 1, "price": 1, "sizes": 1,
            "category_id": 1,
        }).to_list(5000),
        db.categories.find({}, {"_id": 0}).to_list(500),
        db.orders.find({
            "$or": [
                {"created_at": {"$gte": chart_start}},
                {"status": {"$in": ["Orçamento", "Anotado", "Aprovado", "Separado"]}},
            ],
        }, {
            "_id": 0, "created_at": 1, "status": 1, "total": 1, "type": 1,
        }).to_list(5000),
        db.customers.count_documents({}),
        db.commissions.find({"created_at": {"$gte": cur_month, "$lt": next_month}}, {
            "_id": 0, "amount": 1, "created_at": 1,
        }).to_list(5000),
        db.expenses.find({
            "$or": [
                {"date": {"$gte": cur_month, "$lt": next_month}},
                {"type": "MANUTENCAO", "next_review_date": {"$lte": soon}},
            ],
        }, {
            "_id": 0, "amount": 1, "fuel_cost": 1, "toll_cost": 1, "daily_allowance": 1, "date": 1,
            "type": 1, "next_review_date": 1,
        }).to_list(5000),
    )
    cat_map = {c["id"]: c for c in categories}
    totals_by_cat = {c["name"]: {"qty": 0, "value": 0, "color": c.get("color", "#4B5320")}
                     for c in categories if not c.get("parent_id")}
    low_stock = []
    for p in products:
        total_qty = sum(float(s.get("stock", 0)) for s in p.get("sizes", []))
        total_val = total_qty * float(p.get("price", 0))
        cid = p.get("category_id")
        cname = (cat_map.get(cid) or {}).get("name", "Sem Categoria")
        totals_by_cat.setdefault(cname, {"qty": 0, "value": 0, "color": (cat_map.get(cid) or {}).get("color", "#4B5320")})
        totals_by_cat[cname]["qty"] += total_qty
        totals_by_cat[cname]["value"] += total_val
        for s in p.get("sizes", []):
            if float(s.get("stock", 0)) <= float(s.get("stock_min", 0)) and float(s.get("stock_min", 0)) > 0:
                low_stock.append({"id": p["id"], "name": p["name"], "sku": p.get("sku"),
                                  "size": s["size"], "stock": s["stock"], "stock_min": s["stock_min"]})
    orders_today = [o for o in orders if (o.get("created_at", "") or "").startswith(today)]
    pending = [o for o in orders if o.get("status") in ("Orçamento", "Anotado", "Aprovado", "Separado")]
    # commission month
    com_month = money(sum(c.get("amount", 0) for c in coms if (c.get("created_at", "") or "").startswith(cur_month)))
    # expenses month
    month_exps = [e for e in exps if (e.get("date", "") or "").startswith(cur_month)]
    exp_month = money(sum(
        e.get("amount", 0) + e.get("fuel_cost", 0) + e.get("toll_cost", 0) + e.get("daily_allowance", 0)
        for e in month_exps
    ))
    insumos_month = sum(e.get("amount", 0) for e in month_exps if e.get("type") == "INSUMO")
    manut_month = sum(e.get("amount", 0) for e in month_exps if e.get("type") == "MANUTENCAO")
    manut_alerts = sum(1 for e in exps if e.get("type") == "MANUTENCAO" and e.get("next_review_date") and e["next_review_date"][:10] <= soon)
    # sales chart last 7 days
    chart = []
    orders_by_day = {}
    for order in orders:
        order_date = (order.get("created_at", "") or "")[:10]
        if order_date >= chart_start and order.get("status") in ACTIVE_STATUSES and order.get("type") == "VENDA":
            orders_by_day[order_date] = orders_by_day.get(order_date, 0) + order.get("total", 0)
    for i in range(days - 1, -1, -1):
        day = (now - timedelta(days=i)).strftime("%Y-%m-%d")
        chart.append({"date": day, "value": orders_by_day.get(day, 0)})
    return {
        "categories": categories,
        "totals_by_cat": totals_by_cat,
        "orders_today": len(orders_today),
        "orders_today_total": sum(o.get("total", 0) for o in orders_today),
        "insumos_month": insumos_month,
        "manut_month": manut_month,
        "manut_alerts": manut_alerts,
        "pending": len(pending),
        "customers": customers,
        "commission_month": com_month,
        "expenses_month": exp_month,
        "low_stock": low_stock,
        "chart": chart,
    }

app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=allowed_cors_origins(),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Offline-Operation-Id", "Idempotency-Key"],
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("lokal")

_push_tasks = set()


def _notify_occurrence(notification, actor_id=None):
    """Dispara o aviso de uma ocorrência sem travar nem derrubar a operação.

    Quem fez a ação não recebe o próprio aviso; os demais aparelhos com o
    tipo ligado nas preferências recebem. Falha de push nunca desfaz a
    operação que gerou a ocorrência.
    """
    if not notification or push_configuration_missing():
        return
    try:
        task = asyncio.create_task(
            _send_push_notifications([notification], exclude_user_id=actor_id)
        )
    except RuntimeError:
        return
    _push_tasks.add(task)
    task.add_done_callback(_push_tasks.discard)


async def _send_push_notifications(
    notifications, exclude_user_id=None, only_user_id=None, ignore_preferences=False
):
    """Envia com dedupe por aparelho+evento e preferência por usuário."""
    if push_configuration_missing() or not notifications:
        return 0
    query = {"user_id": only_user_id} if only_user_id else {}
    subscriptions = await db.push_subscriptions.find(query).to_list(10000)
    preferences_by_user = {}
    sent = 0
    for subscription_document in subscriptions:
        owner_id = subscription_document.get("user_id")
        if exclude_user_id and owner_id == exclude_user_id:
            continue
        if owner_id not in preferences_by_user:
            preferences_by_user[owner_id] = await _push_preferences(owner_id)
        subscription = subscription_document["subscription"]
        subscription_id = subscription_document["_id"]
        claims = {"sub": os.environ["WEB_PUSH_VAPID_SUBJECT"]}
        for notification in notifications:
            if not ignore_preferences and not preference_allows(
                preferences_by_user[owner_id], notification.get("type")
            ):
                continue
            delivery_id = hashlib.sha256(
                f"{subscription_id}:{notification['id']}".encode()
            ).hexdigest()
            try:
                await db.push_notification_deliveries.insert_one({
                    "_id": delivery_id,
                    "status": "sending",
                    "started_at": datetime.now(timezone.utc),
                })
            except DuplicateKeyError:
                previous = await db.push_notification_deliveries.find_one({"_id": delivery_id})
                if previous and previous.get("status") == "sent":
                    continue
                started = previous.get("started_at") if previous else None
                if started and started.tzinfo is None:
                    started = started.replace(tzinfo=timezone.utc)
                if started and datetime.now(timezone.utc) - started < timedelta(minutes=10):
                    continue
                await db.push_notification_deliveries.update_one(
                    {"_id": delivery_id},
                    {"$set": {"status": "sending", "started_at": datetime.now(timezone.utc)}},
                )
            try:
                await asyncio.to_thread(
                    webpush,
                    subscription_info=subscription,
                    data=json_util.dumps({
                        "title": notification["title"],
                        "body": notification["body"],
                        "url": notification["url"],
                        "type": notification.get("type"),
                        "tag": notification["id"],
                    }),
                    vapid_private_key=os.environ["WEB_PUSH_VAPID_PRIVATE_KEY"],
                    vapid_claims=claims,
                    ttl=60 * 60 * 24,
                )
                await db.push_notification_deliveries.update_one(
                    {"_id": delivery_id},
                    {"$set": {"status": "sent", "sent_at": datetime.now(timezone.utc)}},
                )
                sent += 1
            except WebPushException as error:
                response = getattr(error, "response", None)
                status_code = getattr(response, "status_code", None)
                if status_code in (404, 410):
                    # Assinatura morta (app desinstalado/permissão revogada):
                    # remove para não tentar de novo a cada ocorrência.
                    await db.push_subscriptions.delete_one({"_id": subscription_id})
                    await db.push_notification_deliveries.delete_one({"_id": delivery_id})
                    break
                await db.push_notification_deliveries.delete_one({"_id": delivery_id})
                logger.error("Falha ao enviar notificação push (HTTP %s)", status_code, exc_info=error)
            except (RequestException, ValueError) as error:
                await db.push_notification_deliveries.delete_one({"_id": delivery_id})
                logger.error("Falha ao enviar notificação push: %s", error)
    return sent


async def _send_due_custom_notices(now=None):
    """Dispara avisos personalizados vencidos, em qualquer horário.

    Sem trava de horário comercial: vale o horário que o usuário marcou.
    A ocorrência é reservada atomicamente (last_run_key) antes do envio,
    então reinício do servidor ou dois ciclos ao mesmo tempo não duplicam.
    Só o dono do aviso recebe, respeitando a preferência "Avisos
    personalizados"; com a preferência desligada, a ocorrência não é
    consumida e ainda sai no mesmo dia se ele religar.
    """
    if push_configuration_missing():
        return 0
    local_now = now or datetime.now(ZoneInfo("America/Sao_Paulo"))
    notices = await db.custom_notices.find(
        {"enabled": True}, {"_id": 0}
    ).to_list(5000)
    sent = 0
    for notice in notices:
        occurrence_key = due_occurrence(notice, local_now)
        if not occurrence_key:
            continue
        owner_id = notice.get("owner_id")
        if not preference_allows(
            await _push_preferences(owner_id), "custom_notice"
        ):
            continue
        claim_updates = {
            "last_run_key": occurrence_key,
            "last_run_at": now_iso(),
            "updated_at": now_iso(),
        }
        if not notice.get("repeat"):
            claim_updates["enabled"] = False
        claimed = await db.custom_notices.update_one(
            {
                "id": notice["id"],
                "enabled": True,
                "last_run_key": {"$ne": occurrence_key},
            },
            {"$set": claim_updates},
        )
        if not claimed.modified_count:
            continue
        sent += await _send_push_notifications(
            [custom_notice_notification(notice, occurrence_key)],
            only_user_id=owner_id,
        )
    return sent


async def _send_due_push_notifications():
    if push_configuration_missing():
        return
    local_now = datetime.now(ZoneInfo("America/Sao_Paulo"))
    # Resumo/agendados só em horário comercial; ocorrência imediata
    # (entregue/retirado/estoque) não passa por aqui.
    if local_now.hour < 9 or local_now.hour >= 19:
        return
    today = local_now.date()
    dashboard_events = await db.dashboard_events.find({}, {"_id": 0}).to_list(5000)
    expenses = await db.expenses.find(
        {"type": {"$in": ["MANUTENCAO", "VIAGEM"]}}, {"_id": 0}
    ).to_list(5000)
    orders = await db.orders.find(
        {"status": {"$nin": ["Entregue", "Retirado", "Cancelado"]}},
        {"_id": 0},
    ).to_list(5000)
    notifications = build_due_notifications(dashboard_events, expenses, orders, today)
    notifications += build_scheduled_notifications(orders, expenses, today)
    await _send_push_notifications(notifications)


async def _integration_background_worker():
    while True:
        try:
            integration = await db.google_calendar_integrations.find_one({"_id": "primary"})
            if integration and integration.get("encrypted_token") and not google_configuration_missing():
                last_sync = integration.get("last_sync_at")
                last_sync_time = None
                if last_sync:
                    try:
                        last_sync_time = (
                            last_sync
                            if isinstance(last_sync, datetime)
                            else datetime.fromisoformat(last_sync.replace("Z", "+00:00"))
                        )
                    except (AttributeError, TypeError, ValueError):
                        logger.warning("Data da última sincronização Google inválida")
                    if last_sync_time and last_sync_time.tzinfo is None:
                        last_sync_time = last_sync_time.replace(tzinfo=timezone.utc)
                if not last_sync_time or (
                    datetime.now(timezone.utc) - last_sync_time.astimezone(timezone.utc)
                ).total_seconds() >= 300:
                    try:
                        await _sync_google_calendar()
                    except (RuntimeError, ValueError, PermissionError, OSError, RequestException) as error:
                        await db.google_calendar_integrations.update_one(
                            {"_id": "primary"}, {"$set": {"last_error": str(error)}}
                        )
                        raise
            try:
                await _send_due_custom_notices()
            except (RuntimeError, ValueError, PermissionError, OSError, RequestException, PyMongoError):
                logger.exception("Falha ao disparar avisos personalizados")
            await _send_due_push_notifications()
        except (RuntimeError, ValueError, PermissionError, OSError, RequestException, PyMongoError):
            logger.exception("Falha no ciclo de sincronização ou notificações")
        await asyncio.sleep(60)

@app.on_event("startup")
async def startup():
    if "offline_idempotency" in await db.list_collection_names():
        await db.offline_idempotency.drop()
    photo_cleanup = await db.products.update_many(
        {"photo": {"$exists": True}},
        {"$unset": {"photo": ""}},
    )
    if photo_cleanup.modified_count:
        logger.info("Removed %s legacy product photo(s) from MongoDB.", photo_cleanup.modified_count)
    # Seed size grids
    if await db.size_grids.count_documents({}) == 0:
        await db.size_grids.insert_many([
            {"id": new_id(), "name": "ROUPA", "sizes": ["PP","P","M","G","GG","XG","XGG"], "active": True},
            {"id": new_id(), "name": "CALCADOS", "sizes": [str(n) for n in range(34, 48)], "active": True},
        ])
    # Seed categories
    if await db.categories.count_documents({}) == 0:
        base = [
            ("Fardamento", "#4B5320", "Shirt", "ROUPA"),
            ("Calçados", "#111111", "Footprints", "CALCADOS"),
            ("Acessórios", "#C3B091", "Package", None),
            ("Insígnias", "#B8860B", "Star", None),
            ("Brevês", "#B8860B", "Award", None),
            ("Tático", "#4B5320", "Shield", None),
        ]
        for n, c, i, g in base:
            await db.categories.insert_one({"id": new_id(), "name": n, "color": c, "icon": i,
                                            "parent_id": None, "size_grid": g, "created_at": now_iso()})
    # Seed settings
    if not await db.settings.find_one({"id": "singleton"}):
        await db.settings.insert_one(Settings().model_dump())
    # Indexes
    await db.users.create_index("email", unique=True)
    await db.products.create_index("id")
    await db.orders.create_index("number")
    await db.orders.create_index("created_at")
    await db.commissions.create_index("created_at")
    await db.expenses.create_index("date")
    await db.stock_movements.create_index("created_at")
    await db.day_closures.create_index("date", unique=True)
    await db.google_calendar_oauth_states.create_index("expires_at", expireAfterSeconds=0)
    await db.push_subscriptions.create_index("user_id")
    await db.custom_notices.create_index("id")
    await db.custom_notices.create_index([("owner_id", 1), ("enabled", 1)])
    await db.push_notification_deliveries.create_index("sent_at", expireAfterSeconds=60 * 60 * 24 * 60)
    # Buscas por id (find_one/update_one/delete_one) e filtros frequentes:
    # sem índice, cada uma varre a coleção inteira conforme ela cresce.
    for _collection in ("orders", "customers", "vendors", "vehicles", "expenses",
                        "commissions", "stock_movements", "dashboard_events",
                        "categories", "suppliers", "size_grids", "backups", "users"):
        await db[_collection].create_index("id")
    await db.orders.create_index([("status", 1), ("created_at", -1)])
    await db.orders.create_index("customer_id")
    # Idempotência na criação: uma chave por usuário gera no máximo um pedido.
    await db.orders.create_index(
        [("created_by", 1), ("idempotency_key", 1)],
        unique=True,
        partialFilterExpression={"idempotency_key": {"$type": "string"}},
        name="orders_idempotency_key_unique",
    )
    await db.commissions.create_index([("vendor_id", 1), ("created_at", -1)])
    await db.commissions.create_index("order_id")
    await db.stock_movements.create_index([("product_id", 1), ("created_at", -1)])
    await db.stock_movements.create_index("order_id")
    # Idempotência de estoque: uma chave por usuário gera no máximo um
    # lançamento manual / uma operação de conferência/montagem/desmontagem.
    await db.stock_movements.create_index(
        [("created_by", 1), ("idempotency_key", 1)],
        unique=True,
        partialFilterExpression={"idempotency_key": {"$type": "string"}},
        name="stock_movements_idempotency_key_unique",
    )
    await db.stock_operations.create_index(
        [("created_by", 1), ("operation", 1), ("idempotency_key", 1)],
        unique=True,
        partialFilterExpression={"idempotency_key": {"$type": "string"}},
        name="stock_operations_idempotency_key_unique",
    )
    # SKU único quando os dados permitem: se já houver duplicados antigos,
    # o índice não é criado e a trava fica só na aplicação (sem derrubar
    # a subida do sistema).
    try:
        existing_indexes = await db.products.index_information()
        legacy_sku_index = existing_indexes.get("sku_1")
        if legacy_sku_index and not legacy_sku_index.get("unique"):
            await db.products.drop_index("sku_1")
        await db.products.create_index(
            "sku", unique=True, name="products_sku_unique",
            partialFilterExpression={"sku": {"$type": "string", "$ne": ""}},
        )
    except PyMongoError:
        logger.warning(
            "Índice único de SKU não criado: já existem produtos com SKU duplicado "
            "ou um índice de SKU incompatível."
        )
        await db.products.create_index("sku")
    await db.expenses.create_index([("type", 1), ("date", -1)])
    await db.dashboard_events.create_index([("event_date", -1), ("created_at", -1)])
    await db.audit_logs.create_index("created_at")
    await db.audit_logs.create_index("expires_at", expireAfterSeconds=0)
    await db.auth_rate_limits.create_index("expires_at", expireAfterSeconds=0)
    global _calendar_worker_task
    _calendar_worker_task = asyncio.create_task(_integration_background_worker())
    logger.info("LOKAL MILITAR API started.")

@app.on_event("shutdown")
async def shutdown():
    if _calendar_worker_task:
        _calendar_worker_task.cancel()
        try:
            await _calendar_worker_task
        except asyncio.CancelledError:
            pass
    client.close()
