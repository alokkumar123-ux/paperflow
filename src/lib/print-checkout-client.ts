"use client";

import { auth } from "@/lib/firebase";
import { authPost } from "@/lib/auth-fetch";

const endpoint = "/api/payments/checkout";
type PaymentResult = "processing" | "dismissed";
type CheckoutSession = { paid: true } | {
  paid?: false; keyId: string; providerOrderId: string; amount: number; ticket?: string;
};
type CheckoutOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  config?: {
    display: {
      blocks: Record<string, { name: string; instruments: { method: "upi" }[] }>;
      sequence: string[];
      preferences: { show_default_blocks: boolean };
    };
  };
  handler: (payment: unknown) => void;
  modal: { ondismiss: () => void };
};
type Checkout = { open(): void };
type CheckoutConstructor = new (options: CheckoutOptions) => Checkout;
type PreparedPayment = {
  paid: false;
  testMode: boolean;
  amount: number;
  start: (finished: (result: PaymentResult) => void) => void;
};

let checkoutScript: Promise<CheckoutConstructor> | undefined;

function loadCheckout() {
  if (checkoutScript) return checkoutScript;
  const browser = window as Window & { Razorpay?: CheckoutConstructor };
  checkoutScript = new Promise<CheckoutConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    const timer = window.setTimeout(fail, 12_000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      checkoutScript = undefined;
      reject(new Error("Couldn’t load Razorpay. Try again."));
    }
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      window.clearTimeout(timer);
      if (browser.Razorpay) resolve(browser.Razorpay);
      else fail();
    };
    document.head.append(script);
  });
  return checkoutScript;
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
  const Razorpay = await loadCheckout();

  return {
    paid: false, testMode, amount: amount / 100,
    start(finished) {
      let active = true;
      function finish(result: PaymentResult) {
        if (!active) return;
        active = false;
        finished(result);
      }
      function onSuccess(payment: unknown) {
        if (!active) return;
        finish("processing");
        void authPost(endpoint, { orderId, action: "verify", payment }).catch(() => {});
      }

      new Razorpay({
        key: keyId, order_id: providerOrderId, amount, currency: "INR",
        name: "PaperFlow", description: ticket ? "Print ticket " + ticket : "Print order",
        // Standard Checkout handles mobile UPI intent and desktop QR automatically.
        ...(testMode ? {} : {
          config: {
            display: {
              blocks: { upi: { name: "Pay via UPI", instruments: [{ method: "upi" as const }] } },
              sequence: ["block.upi"],
              preferences: { show_default_blocks: false },
            },
          },
        }),
        handler: onSuccess, modal: { ondismiss: () => finish("dismissed") },
      }).open();
    },
  };
}
