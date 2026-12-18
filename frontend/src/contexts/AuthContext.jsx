import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { clearOfflineData, isNetworkFailure } from "@/lib/offline";
import { DEFAULT_DASHBOARD_PREFERENCES, mergeDashboardPreferences } from "@/pages/dashboardPreferences";
import {
  DEFAULT_APPEARANCE,
  DEFAULT_THEME,
  appearanceCssVariables,
  normalizeAppearance,
} from "@/lib/appearance";

export { DEFAULT_THEME };

const AuthCtx = createContext(null);

const readSavedAppearance = () => {
  try {
    return normalizeAppearance({
      background_color: localStorage.getItem("system_background_color"),
      panel_color: localStorage.getItem("system_panel_color"),
      theme: JSON.parse(localStorage.getItem("system_theme") || "{}"),
      screensaver: JSON.parse(localStorage.getItem("system_screensaver") || "null"),
    });
  } catch {
    return DEFAULT_APPEARANCE;
  }
};
const readDashboardPreferences = () => {
  try {
    return mergeDashboardPreferences(JSON.parse(localStorage.getItem("dashboard_preferences") || "null"));
  } catch {
    return DEFAULT_DASHBOARD_PREFERENCES;
  }
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined);
  const [publicAccess, setPublicAccess] = useState(false);
  // Aparência vigente na tela (pode ser prévia não salva) e a última
  // aparência salva no servidor, para descartar/rolar de volta.
  const [appearance, setAppearance] = useState(readSavedAppearance);
  const [savedAppearance, setSavedAppearance] = useState(readSavedAppearance);
  const [dashboardPreferences, setDashboardPreferences] = useState(readDashboardPreferences);
  // Últimas preferências do dashboard salvas no servidor, para a tela de
  // personalização saber o que está sujo e poder descartar a prévia.
  const [savedDashboardPreferences, setSavedDashboardPreferences] = useState(readDashboardPreferences);
  const bg = appearance.background_color;
  const panel = appearance.panel_color;
  const theme = appearance.theme;

  // Splash inicial (logo em fundo preto) sai suavemente quando a sessão
  // resolve — online, offline pela base local ou indo para o login.
  useEffect(() => {
    if (user === undefined) return undefined;
    const splash = document.getElementById("lm-splash");
    if (!splash) return undefined;
    splash.classList.add("lm-splash-hide");
    document.documentElement.style.overflow = "visible";
    document.body.style.overflow = "visible";
    const timer = window.setTimeout(() => splash.remove(), 500);
    return () => window.clearTimeout(timer);
  }, [user]);

  useEffect(() => {
    const style = document.documentElement.style;
    for (const [name, value] of Object.entries(appearanceCssVariables(appearance))) {
      style.setProperty(name, value);
    }
    document.body.style.backgroundColor = appearance.background_color;
  }, [appearance]);

  // Prévia: muda a tela na hora, sem gravar no navegador nem no servidor.
  // Antes cada controle gravava no localStorage mesmo sem salvar, então
  // sair da tela mantinha a mudança e o próximo login a revertia.
  const previewAppearance = useCallback((patch) => {
    setAppearance((current) => normalizeAppearance({
      ...current,
      ...patch,
      theme: { ...current.theme, ...(patch.theme || {}) },
      screensaver: { ...current.screensaver, ...(patch.screensaver || {}) },
    }));
  }, []);
  const applyBg = useCallback((color) => previewAppearance({ background_color: color }), [previewAppearance]);
  const applyPanel = useCallback((color) => previewAppearance({ panel_color: color }), [previewAppearance]);
  const applyTheme = useCallback((patch) => previewAppearance({ theme: patch }), [previewAppearance]);

  // Aparência vinda do servidor ou recém-salva: vira a vigente, a salva e
  // o cache local, sempre como um conjunto só.
  const commitAppearance = useCallback((settings) => {
    const next = normalizeAppearance(settings);
    setAppearance(next);
    setSavedAppearance(next);
    localStorage.setItem("system_background_color", next.background_color);
    localStorage.setItem("system_panel_color", next.panel_color);
    localStorage.setItem("system_theme", JSON.stringify(next.theme));
    localStorage.setItem("system_screensaver", JSON.stringify(next.screensaver));
    return next;
  }, []);
  const discardAppearancePreview = useCallback(() => {
    setAppearance(savedAppearance);
  }, [savedAppearance]);

  // Preferências vindas do servidor ou recém-salvas: viram as vigentes,
  // as salvas e o cache local. O valor do servidor substitui o local por
  // inteiro (sem mesclar com a prévia), senão seleção/ordem apagadas em
  // outro aparelho voltavam ao recarregar.
  const applyDashboardPreferences = useCallback((value) => {
    const next = mergeDashboardPreferences(value);
    setDashboardPreferences(next);
    setSavedDashboardPreferences(next);
    localStorage.setItem("dashboard_preferences", JSON.stringify(next));
    return next;
  }, []);
  // Prévia da personalização: muda a tela na hora, sem gravar no
  // navegador nem no servidor. Antes cada clique gravava no
  // localStorage mesmo sem salvar, então sair sem salvar mantinha a
  // mudança neste aparelho e o próximo login a revertia.
  const previewDashboardPreferences = useCallback((value) => {
    const next = mergeDashboardPreferences(value);
    setDashboardPreferences(next);
    return next;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const applySettings = (response) => {
      if (cancelled) return;
      commitAppearance(response.data);
      if (response.data.dashboard_preferences) applyDashboardPreferences(response.data.dashboard_preferences);
    };
    const initialize = async () => {
      const modeRequest = api.get("/auth/mode").catch((error) => {
        console.error("Não foi possível verificar o modo de acesso.", error);
        return null;
      });
      const token = localStorage.getItem("lokal_token") || sessionStorage.getItem("lokal_token");
      const userRequest = token
        ? api.get("/auth/me").then((response) => ({ response }), (error) => ({ error }))
        : null;
      if (token) {
        api.get("/settings").then(applySettings).catch((error) => {
          console.error("Não foi possível carregar as configurações.", error);
        });
      }
      const modeResponse = await modeRequest;
      const isPublic = Boolean(modeResponse?.data?.public_access);
      if (cancelled) return;
      setPublicAccess(isPublic);
      if (!isPublic) sessionStorage.removeItem("lokal_public_access");

      if (!token) {
        const publicSession = isPublic && sessionStorage.getItem("lokal_public_access") === "true";
        const publicUser = publicSession ? {
          id: "public-access",
          email: "",
          name: "Acesso público",
          role: "admin",
        } : null;
        setUser(publicUser);
        if (publicUser) {
          api.get("/settings").then(applySettings).catch((error) => {
            console.error("Não foi possível carregar as configurações.", error);
          });
        }
        return;
      }
      try {
        const { response, error } = await userRequest;
        if (error) throw error;
        if (!cancelled) {
          setUser(response.data);
        }
      } catch (error) {
        // Offline com sessão salva: entra com o usuário guardado e opera
        // na base local; a sessão é revalidada quando a rede voltar.
        if (!cancelled && isNetworkFailure(error)) {
          try {
            const saved = JSON.parse(
              localStorage.getItem("lokal_user") || sessionStorage.getItem("lokal_user") || "null",
            );
            if (saved?.id) { setUser(saved); return; }
          } catch { /* segue para login */ }
        }
        if (!cancelled) {
          setUser(null);
          if (error.response) {
            localStorage.removeItem("lokal_token");
            sessionStorage.removeItem("lokal_token");
            localStorage.removeItem("lokal_user");
            sessionStorage.removeItem("lokal_user");
          }
        }
      }
    };
    initialize();
    return () => { cancelled = true; };
  }, [applyDashboardPreferences, commitAppearance]);

  const login = async (email, password, remember = true) => {
    const { data } = await api.post("/auth/login", { email, password });
    localStorage.removeItem("lokal_token");
    sessionStorage.removeItem("lokal_token");
    sessionStorage.removeItem("lokal_public_access");
    localStorage.removeItem("lokal_user");
    sessionStorage.removeItem("lokal_user");
    (remember ? localStorage : sessionStorage).setItem("lokal_token", data.access_token);
    (remember ? localStorage : sessionStorage).setItem("lokal_user", JSON.stringify(data.user));
    setUser(data.user);
    // Aparência/dashboard do servidor valem já neste login, sem recarregar.
    try {
      const settings = await api.get("/settings");
      commitAppearance(settings.data);
      if (settings.data.dashboard_preferences) applyDashboardPreferences(settings.data.dashboard_preferences);
    } catch {
      // Mantém as preferências locais se as configurações não carregarem.
    }
    return data.user;
  };

  const logout = useCallback(() => {
    // Base local e fila são do usuário que sai: limpa para o próximo
    // login neste navegador não ver os dados dele.
    clearOfflineData().catch(() => {});
    localStorage.removeItem("lokal_token");
    sessionStorage.removeItem("lokal_token");
    sessionStorage.removeItem("lokal_public_access");
    localStorage.removeItem("lokal_user");
    sessionStorage.removeItem("lokal_user");
    setUser(null);
    window.location.href = "/login";
  }, []);

  const enterPublicAccess = () => {
    if (!publicAccess) return;
    sessionStorage.setItem("lokal_public_access", "true");
    const publicUser = {
      id: "public-access",
      email: "",
      name: "Acesso público",
      role: "admin",
    };
    setUser(publicUser);
  };

  return (
    <AuthCtx.Provider value={{
      user, login, logout, publicAccess, enterPublicAccess, bg, applyBg, panel, applyPanel, theme, applyTheme,
      appearance, savedAppearance, previewAppearance, commitAppearance, discardAppearancePreview,
      dashboardPreferences, savedDashboardPreferences, applyDashboardPreferences, previewDashboardPreferences,
    }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
