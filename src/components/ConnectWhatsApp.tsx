"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, MessageCircle } from "lucide-react";
import { authPost } from "@/lib/auth-fetch";

export type WhatsAppSignup = { appId: string; configId: string; version: string };
type FacebookSdk = {
  init: (options: { appId: string; version: string; xfbml: boolean; cookie: boolean }) => void;
  login: (callback: (result: { authResponse?: { code?: string } }) => void, options: {
    config_id: string; response_type: "code"; override_default_response_type: true;
    extras: { version: "v4"; featureType: "whatsapp_business_app_onboarding"; setup: Record<string, never> };
  }) => void;
};

let sdkPromise: Promise<FacebookSdk> | undefined;

function loadFacebookSdk() {
  const browser = window as Window & { FB?: FacebookSdk; fbAsyncInit?: () => void };
  if (browser.FB) return Promise.resolve(browser.FB);
  sdkPromise ??= new Promise<FacebookSdk>((resolve, reject) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(failed, 12_000);
    function failed() {
      window.clearTimeout(timer);
      script.remove();
      sdkPromise = undefined;
      reject(new Error("Couldn’t load Meta signup. Check your connection and try again."));
    }
    browser.fbAsyncInit = () => {
      if (!browser.FB) { failed(); return; }
      window.clearTimeout(timer);
      resolve(browser.FB);
    };
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.onerror = failed;
    document.head.append(script);
  });
  return sdkPromise;
}

function signupWithFacebook(sdk: FacebookSdk, configId: string, signal: AbortSignal) {
  return new Promise<{ code: string; wabaId: string; phoneId?: string }>((resolve, reject) => {
    let code: string | undefined;
    let wabaId: string | undefined;
    let phoneId: string | undefined;
    const timeout = window.setTimeout(() => fail("Meta signup timed out. Open it again to continue."), 300_000);
    let completionTimeout: number | undefined;

    function cleanup() {
      window.clearTimeout(timeout);
      window.clearTimeout(completionTimeout);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", onAbort);
    }
    function fail(message: string) {
      cleanup();
      reject(new Error(message));
    }
    function onAbort() { fail("WhatsApp signup stopped."); }
    function complete() {
      if (!code || !wabaId) return;
      cleanup();
      resolve({ code, wabaId, phoneId });
    }
    function onMessage(event: MessageEvent) {
      if (!/^https:\/\/(?:[a-z0-9-]+\.)*facebook\.com$/i.test(event.origin)) return;
      try {
        const message = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (message.event === "CANCEL") { fail("Meta signup was canceled. You can try again."); return; }
        if (message.event === "ERROR") { fail("Meta couldn’t complete signup. Check your WhatsApp Business account and try again."); return; }
        if (message.event === "FINISH_ONLY_WABA") { fail("Select a WhatsApp Business phone number in Meta to finish connecting."); return; }
        if (["FINISH", "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"].includes(message.event)) {
          if (typeof message.data?.waba_id === "string") wabaId = message.data.waba_id;
          if (typeof message.data?.phone_number_id === "string") phoneId = message.data.phone_number_id;
          complete();
        }
      } catch { /* Ignore unrelated messages from Meta. */ }
    }

    signal.addEventListener("abort", onAbort, { once: true });
    window.addEventListener("message", onMessage);
    try {
      sdk.login((result) => {
        code = result.authResponse?.code;
        if (!code) { fail("Meta signup closed before the number was authorized. Try again."); return; }
        completionTimeout = window.setTimeout(() => fail("Meta didn’t return a WhatsApp account. Try again and select a number."), 5000);
        complete();
      }, {
        config_id: configId, response_type: "code", override_default_response_type: true,
        extras: { version: "v4", featureType: "whatsapp_business_app_onboarding", setup: {} },
      });
    } catch { fail("Couldn’t open Meta signup. Allow pop-ups and try again."); }
  });
}

export default function ConnectWhatsApp({ shopId, signup, connected, onConnected }: {
  shopId: string; signup: WhatsAppSignup; connected: boolean; onConnected: (number: string) => void;
}) {
  const [sdk, setSdk] = useState<FacebookSdk>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const attempt = useRef<AbortController | null>(null);
  const { appId, configId, version } = signup;

  useEffect(() => {
    let active = true;
    loadFacebookSdk().then((facebook) => {
      if (!active) return;
      facebook.init({ appId, version, xfbml: false, cookie: false });
      setSdk(facebook);
    }).catch((reason: Error) => { if (active) setError(reason.message); });
    return () => {
      active = false;
      attempt.current?.abort();
      attempt.current = null;
    };
  }, [appId, version, retry]);

  async function connect() {
    if (!sdk || attempt.current) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await signupWithFacebook(sdk, configId, controller.signal);
      const response = await authPost("/api/whatsapp/connect", { shopId, ...result });
      const { number } = await response.json();
      if (!controller.signal.aborted) onConnected(number);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Couldn’t connect WhatsApp.");
    } finally {
      if (attempt.current === controller) {
        attempt.current = null;
        setBusy(false);
      }
    }
  }

  return <div className="space-y-2" aria-live="polite">
    <button type="button" onClick={sdk ? connect : () => { setError(""); setRetry((value) => value + 1); }}
      disabled={busy || (!sdk && !error)}
      className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-900 disabled:opacity-60">
      {busy || (!sdk && !error) ? <Loader2 className="animate-spin" size={16} /> : <MessageCircle size={16} />}
      {busy ? "Connecting to Meta…" : !sdk && error ? "Retry Meta signup" : connected ? "Reconnect WhatsApp" : "Connect WhatsApp"}
    </button>
    {error && <p role="alert" className="max-w-sm text-sm text-red-800">{error}</p>}
  </div>;
}
