import axios from "axios";

const configuredUrl = process.env.REACT_APP_BACKEND_URL?.trim().replace(/\/+$/, "") || "";
const productionApiUrl = "https://lokalmilitar-api.onrender.com";
const backendUrl =
  configuredUrl === "https://lokalmilitar.onrender.com" ? productionApiUrl : configuredUrl;
const isRemoteBrowser =
  typeof window !== "undefined" &&
  !["localhost", "127.0.0.1"].includes(window.location.hostname);
const pointsToLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(backendUrl);
const BACKEND_URL =
  pointsToLocalhost && isRemoteBrowser
    ? productionApiUrl
    : backendUrl || (isRemoteBrowser ? productionApiUrl : "");
export const API = `${BACKEND_URL}/api`;

export const api = axios.create({ baseURL: API });

// Cache curto + deduplicação de GETs: várias telas pedem as mesmas listas
// (/products, /categories, /settings...) ao navegar, e componentes vizinhos
// disparam o mesmo GET ao mesmo tempo. Guardamos a resposta por poucos
// segundos e reaproveitamos a requisição em andamento. Qualquer escrita
// (POST/PUT/PATCH/DELETE) limpa o cache, então telas recarregadas depois de
// salvar sempre veem dados novos. Auth e downloads (blob) nunca são cacheados;
// passe { cache: false } num GET para forçar rede.
const GET_CACHE_TTL_MS = 15_000;
const getCache = new Map();
const inFlightGets = new Map();

export const clearApiCache = () => {
  getCache.clear();
  inFlightGets.clear();
};

const cloneResponse = (response) => ({
  ...response,
  data: response.data === undefined ? response.data : JSON.parse(JSON.stringify(response.data)),
});

const cacheableGet = (url, config) =>
  config?.cache !== false &&
  !config?.responseType &&
  !String(url).startsWith("/auth/");

const rawGet = api.get.bind(api);
api.get = (url, config = {}) => {
  if (!cacheableGet(url, config)) return rawGet(url, config);
  const key = `${url}?${JSON.stringify(config.params || {})}`;
  const cached = getCache.get(key);
  if (cached && Date.now() - cached.at < GET_CACHE_TTL_MS) {
    return Promise.resolve(cloneResponse(cached.response));
  }
  if (!inFlightGets.has(key)) {
    inFlightGets.set(
      key,
      rawGet(url, config)
        .then((response) => {
          getCache.set(key, { at: Date.now(), response });
          return response;
        })
        .finally(() => inFlightGets.delete(key)),
    );
  }
  return inFlightGets.get(key).then(cloneResponse);
};

["post", "put", "patch", "delete"].forEach((method) => {
  const raw = api[method].bind(api);
  api[method] = (...args) => raw(...args).finally(clearApiCache);
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem("lokal_token") || sessionStorage.getItem("lokal_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(undefined, (error) => {
  if (error.response?.status === 401) {
    localStorage.removeItem("lokal_token");
    sessionStorage.removeItem("lokal_token");
    localStorage.removeItem("lokal_user");
    sessionStorage.removeItem("lokal_user");
    sessionStorage.removeItem("lokal_public_access");
    if (window.location.pathname !== "/login") window.location.href = "/login";
  }
  return Promise.reject(error);
});

export const formatBRL = (v) =>
  Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export const formatDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("pt-BR") + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
};

export const formatDateShort = (iso) => {
  if (!iso) return "";
  // Datas puras (AAAA-MM-DD) são locais; sem isso o fuso volta um dia.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  const d = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("pt-BR");
};
