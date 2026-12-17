import { api } from "@/lib/api";

const decodeVapidKey = (value) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(window.atob(padded), (character) => character.charCodeAt(0));
};

const sameKey = (subscription, publicKey) => {
  const current = subscription?.options?.applicationServerKey;
  if (!current) return false;
  const expected = decodeVapidKey(publicKey);
  const actual = new Uint8Array(current);
  return actual.length === expected.length
    && actual.every((byte, index) => byte === expected[index]);
};

export const isMobileDevice = () => (
  navigator.userAgentData?.mobile
  || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
);

export const isIosDevice = () => /iPhone|iPad|iPod/i.test(navigator.userAgent);

export const isInstalledApp = () => (
  window.matchMedia?.("(display-mode: standalone)").matches
  || navigator.standalone === true
);

export const pushSupport = () => ({
  supported: "Notification" in window && "serviceWorker" in navigator && "PushManager" in window,
  permission: "Notification" in window ? Notification.permission : "unsupported",
});

export const currentPushSubscription = async () => {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/push-service-worker.js");
  return registration ? registration.pushManager.getSubscription() : null;
};

export const enablePushNotifications = async () => {
  if (!pushSupport().supported) {
    throw new Error("Este navegador não oferece notificações push");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "As notificações estão bloqueadas para este site. Libere nas configurações do navegador/aplicativo e tente de novo."
        : "Permita as notificações do navegador para ativar os avisos",
    );
  }

  const registration = await navigator.serviceWorker.register("/push-service-worker.js");
  await navigator.serviceWorker.ready;
  const { data } = await api.get("/notifications/push/public-key");
  let subscription = await registration.pushManager.getSubscription();
  // Assinatura criada com outra chave VAPID (servidor reconfigurado) nunca
  // recebe push: descarta e assina de novo com a chave atual.
  if (subscription && !sameKey(subscription, data.public_key)) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeVapidKey(data.public_key),
    });
  }
  await api.post("/notifications/push/subscribe", subscription.toJSON());
  return subscription;
};

export const disablePushNotifications = async () => {
  const subscription = await currentPushSubscription();
  if (subscription) {
    await api.delete("/notifications/push/subscribe", { data: subscription.toJSON() });
    await subscription.unsubscribe();
  }
};
