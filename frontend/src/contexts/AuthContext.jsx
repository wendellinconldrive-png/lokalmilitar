import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { clearOfflineData, isNetworkFailure } from "@/lib/offline";
import {
  SESSION_TIMEOUT_MS, dismissSplash, optimisticUser, readSavedUser, readToken,
  withSessionTimeout,
} from "@/lib/session";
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
    // Remove o nó de uma vez (não só esconde): já houve caso de a sessão
    // resolver, o conteúdo carregar atrás e o splash nunca sair.
    dismissSplash();
    return undefined;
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
    const loadSettings = () => {
      api.get("/settings").then(applySettings).catch((error) => {
        console.error("Não foi possível carregar as configurações.", error);
      });
    };
    const clearSession = () => {
      localStorage.removeItem("lokal_token");
      sessionStorage.removeItem("lokal_token");
      localStorage.removeItem("lokal_user");
      sessionStorage.removeItem("lokal_user");
    };
    const initialize = async () => {
      const token = readToken();
      const savedUser = readSavedUser();
      const optimistic = optimisticUser({ token, savedUser });

      // Entrada otimista: com token + usuário salvo, a sessão resolve já
      // e o splash sai; a revalidação roda em segundo plano. Antes a
      // abertura esperava /auth/mode sem timeout e, com o servidor
      // acordando, a tela de carregamento ficava pendurada.
      if (optimistic) {
        setUser(optimistic);
        loadSettings();
      }

      // Modo público nunca trava a sessão: timeout curto e resultado
      // aplicado quando voltar.
      const modeRequest = withSessionTimeout(
        api.get("/auth/mode", { timeout: SESSION_TIMEOUT_MS }),
      ).catch((error) => {
        console.error("Não foi possível verificar o modo de acesso.", error);
        return null;
      });

      if (token) {
        try {
          const response = await withSessionTimeout(
            api.get("/auth/me", { timeout: SESSION_TIMEOUT_MS }),
          );
          if (!cancelled) {
            setUser(response.data);
            const storage = localStorage.getItem("lokal_token") ? localStorage : sessionStorage;
            storage.setItem("lokal_user", JSON.stringify(response.data));
            if (!optimistic) loadSettings();
          }
        } catch (error) {
          if (cancelled) return;
          if (isNetworkFailure(error)) {
            // Offline/servidor dormindo: mantém a entrada otimista; sem
            // usuário salvo não há como entrar offline, vai para o login.
            if (!optimistic) setUser(null);
          } else {
            clearSession();
            setUser(null);
          }
        }
      }

      const modeResponse = await modeRequest;
      if (cancelled) return;
      const isPublic = Boolean(modeResponse?.data?.public_access);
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
        if (publicUser) loadSettings();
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
