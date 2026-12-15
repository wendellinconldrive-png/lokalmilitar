import "@/App.css";
import React, { lazy, useEffect, useRef } from "react";
import { BrowserRouter, Routes, Route, useNavigate, useLocation } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/contexts/AuthContext";
import AppLayout from "@/components/layout/AppLayout";
import Login from "@/pages/Login";

// Cada tela vira um chunk separado: o navegador só baixa o código da tela
// aberta (Dashboard traz recharts, Pedidos é a maior tela, etc.), em vez de
// baixar o sistema inteiro já na tela de login.
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Products = lazy(() => import("@/pages/Products"));
const Stock = lazy(() => import("@/pages/Stock"));
const Orders = lazy(() => import("@/pages/Orders"));
const Commissions = lazy(() => import("@/pages/Commissions"));
const ExpensePayments = lazy(() => import("@/pages/ExpensePayments"));
const DesignAgent = lazy(() => import("@/pages/DesignAgent"));
const Settings = lazy(() => import("@/pages/Settings"));
const simplePage = (name) =>
  lazy(() => import("@/pages/SimplePages").then((module) => ({ default: module[name] })));
const Customers = simplePage("Customers");
const Categories = simplePage("Categories");
const Suppliers = simplePage("Suppliers");
const Vehicles = simplePage("Vehicles");
const Insumos = simplePage("Insumos");
const Viagens = simplePage("Viagens");
const Manutencao = simplePage("Manutencao");

function GlobalShortcuts() {
  const navigate = useNavigate();
  const location = useLocation();
  const requestId = useRef(0);

  useEffect(() => {
    const handleShortcut = (event) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "p" && location.pathname !== "/login") {
        event.preventDefault();
        requestId.current += 1;
        navigate("/pedidos", { state: { newOrderShortcut: requestId.current } });
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [location.pathname, navigate]);

  return null;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <GlobalShortcuts />
        <ScrollToTop />
        <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<AppLayout />}>
              <Route path="/" element={<Dashboard />} />
              <Route path="/produtos" element={<Products />} />
              <Route path="/estoque" element={<Stock />} />
              <Route path="/pedidos" element={<Orders />} />
              <Route path="/trocas" element={<Orders mode="trocas" />} />
              <Route path="/clientes" element={<Customers />} />
              <Route path="/categorias" element={<Categories />} />
              <Route path="/fornecedores" element={<Suppliers />} />
              <Route path="/veiculos" element={<Vehicles />} />
              <Route path="/comissoes" element={<Commissions />} />
              <Route path="/gastos-pagamentos" element={<ExpensePayments />} />
              <Route path="/agente-design" element={<DesignAgent />} />
              <Route path="/insumos" element={<Insumos />} />
              <Route path="/viagens" element={<Viagens />} />
              <Route path="/manutencao" element={<Manutencao />} />
              <Route path="/configuracoes" element={<Settings />} />
            </Route>
        </Routes>
      </BrowserRouter>
      <Toaster position="top-right" />
    </AuthProvider>
  );
}

export default App;
