"use client";

import { auth } from "@/lib/firebase";
import { authPost } from "@/lib/auth-fetch";

const endpoint = "/api/payments/checkout";
const upiAppLabels: Record<string, string> = {
  any: "Choose on this phone",
  gpay: "Google Pay",
  phonepe: "PhonePe",
  paytm: "Paytm",
  cred: "CRED",
  bhim: "BHIM",
  popclubapp: "POP UPI",
  mobikwik: "MobiKwik",
  super_money: "super.money",
  moneyview: "Moneyview",
  icici: "iMobile Pay",
  navi: "Navi",
  payzapp: "PayZapp",
};

type PaymentResult = "processing" | "dismissed" | "failed";
type CheckoutSession = { paid: true } | {
  paid?: false; keyId: string; providerOrderId: string; amount: number; ticket?: string;
};

type CheckoutOptions = {
  key: string;
  order_id?: string;
  amount?: number;
  currency?: "INR";
  name?: string;
  description?: string;
  handler?: (payment: unknown) => void;
  modal?: { ondismiss: () => void };
};
type Checkout = {
  open(): void;
  createPayment(
    data: { order_id: string; amount: number; currency: "INR"; method: "upi"; upi?: { qr: true; timeout: number } },
    options?: { app: string },
  ): unknown;
  getSupportedUpiIntentApps(): Promise<string[]>;
  on(event: "payment.success" | "payment.error" | "payment.failure", callback: (payment: unknown) => void): void;
  emit(event: "payment.cancel"): void;
};
type CheckoutConstructor = new (options: CheckoutOptions) => Checkout;
type PreparedPayment = {
  paid: false;
  testMode: boolean;
  amount: number;
  apps: { id: string; label: string }[];
  start: (app: string | undefined, finished: (result: PaymentResult) => void) => () => void;
};

const scripts = new Map<string, Promise<CheckoutConstructor>>();

function loadCheckout(filename: "razorpay" | "checkout") {
  const existing = scripts.get(filename);
  if (existing) return existing;
  const browser = window as Window & { Razorpay?: CheckoutConstructor };
  const loading = new Promise<CheckoutConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(fail, 12_000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      scripts.delete(filename);
      reject(new Error("Couldn’t load Razorpay. Try again."));
    }
    script.src = "https://checkout.razorpay.com/v1/" + filename + ".js";
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      window.clearTimeout(timer);
      if (browser.Razorpay) resolve(browser.Razorpay);
      else fail();
    };
    document.head.append(script);
  });
  scripts.set(filename, loading);
  return loading;
}

export async function checkPrintPayment(orderId: string) {
  const response = await authPost(endpoint, { orderId, action: "status" });
  return (await response.json()).paid === true;
}

export async function preparePrintUpi(orderId: string): Promise<{ paid: true } | PreparedPayment> {
  await auth.authStateReady();
  const session = await (await authPost(endpoint, { orderId })).json() as CheckoutSession;
  if (session.paid) return { paid: true };
  const { keyId, providerOrderId, amount, ticket } = session;
  const testMode = keyId.startsWith("rzp_test_");
  const Razorpay = await loadCheckout(testMode ? "checkout" : "razorpay");
  const options = { key: keyId, order_id: providerOrderId, amount, currency: "INR" } as const;
  const supported = testMode ? [] : await new Razorpay(options).getSupportedUpiIntentApps().catch(() => []);
  const apps = Array.isArray(supported) ? [...new Set(supported)]
    .filter((id) => Object.hasOwn(upiAppLabels, id))
    .sort((first, second) => Number(second === "any") - Number(first === "any"))
    .map((id) => ({ id, label: upiAppLabels[id] })) : [];

  return {
    paid: false, testMode, apps, amount: amount / 100,
    start(app, finished) {
      let active = true;
      function finish(result: PaymentResult) {
        if (!active) return;
        active = false;
        finished(result);
      }
      function onSuccess(payment: unknown) {
        if (!active) return;
        finish("processing");
        const signature = (payment as { razorpay_signature?: unknown } | null)?.razorpay_signature;
        if (typeof signature === "string") {
          void authPost(endpoint, { orderId, action: "verify", payment }).catch(() => {});
        } else {
          void checkPrintPayment(orderId).catch(() => {});
        }
      }

      if (testMode) {
        new Razorpay({
          ...options, name: "PaperFlow", description: ticket ? "Print ticket " + ticket : "Print order",
          handler: onSuccess, modal: { ondismiss: () => finish("dismissed") },
        }).open();
        return () => { active = false; };
      }

      const payment = new Razorpay(options);
      payment.on("payment.success", onSuccess);
      payment.on("payment.error", () => finish("failed"));
      payment.on("payment.failure", () => finish("failed"));
      const intent = app && apps.some((item) => item.id === app) ? app : undefined;
      const data = { order_id: providerOrderId, amount, currency: "INR", method: "upi" } as const;
      const started = intent ? payment.createPayment(data, { app: intent })
        : payment.createPayment({ ...data, upi: { qr: true, timeout: 10 } });
      void Promise.resolve(started).catch(() => finish("failed"));
      return () => {
        if (!active) return;
        finish("dismissed");
        payment.emit("payment.cancel");
      };
    },
  };
}
