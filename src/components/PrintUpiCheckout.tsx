"use client";

import { useEffect, useRef, useState } from "react";
import { checkPrintPayment, preparePrintUpi } from "@/lib/print-checkout-client";

const payButton = "rounded-xl bg-[#191919] px-5 py-3 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-60";
const otherButton = "rounded-lg border border-neutral-300 px-3 py-2 text-sm font-semibold hover:bg-neutral-50 disabled:opacity-60";
type Preparation = Awaited<ReturnType<typeof preparePrintUpi>>;

export default function PrintUpiCheckout({ orderId, onPaid }: { orderId: string; onPaid?: () => void }) {
  const [prepared, setPrepared] = useState<Preparation>();
  const [step, setStep] = useState<"ready" | "paying" | "confirming">("ready");
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);
  const preparing = useRef<{ orderId: string; promise: Promise<Preparation> } | null>(null);
  const inProgress = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    if (preparing.current?.orderId !== orderId) {
      preparing.current = { orderId, promise: preparePrintUpi(orderId) };
    }
    void preparing.current.promise.then((session) => {
      if (!mounted.current) return;
      setPrepared(session);
      if (session.paid) setStep("confirming");
    }).catch((reason: unknown) => {
      if (mounted.current) setError(reason instanceof Error ? reason.message : "Couldn’t prepare payment.");
    });
    return () => { mounted.current = false; };
  }, [orderId, retry]);

  useEffect(() => {
    if (prepared?.paid) {
      onPaid?.();
      return;
    }
    if (!attempted) return;
    let active = true;
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        if (await checkPrintPayment(orderId) && active) {
          setPrepared({ paid: true });
          setStep("confirming");
        }
      } catch {
        // The explicit payment status button reports errors and allows a retry.
      } finally {
        running = false;
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 4_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [onPaid, orderId, prepared, attempted, step]);

  function pay() {
    if (!prepared || prepared.paid || inProgress.current) return;
    inProgress.current = true;
    setStep("paying");
    setAttempted(true);
    setStatus("");
    setError("");
    try {
      // Opening checkout inside the tap preserves the browser's user gesture.
      prepared.start((result) => {
        if (!mounted.current) return;
        inProgress.current = false;
        setStep((current) => current === "confirming" || result === "processing" ? "confirming" : "ready");
        if (result === "dismissed") setStatus("If you already paid, check your payment status before trying again.");
      });
    } catch {
      inProgress.current = false;
      setStep("ready");
      setError("Couldn’t open Razorpay. Try again.");
    }
  }

  async function check() {
    setChecking(true);
    setError("");
    try {
      const paid = await checkPrintPayment(orderId);
      if (paid) { setPrepared({ paid: true }); setStep("confirming"); }
      setStatus(paid ? "Payment confirmed. Updating your ticket…" : "Razorpay hasn’t confirmed payment yet.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t check the payment. Try again.");
    } finally {
      setChecking(false);
    }
  }

  const testMode = prepared && !prepared.paid && prepared.testMode;
  return (
    <div className="space-y-3 border-b border-neutral-200 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        {!prepared && error ? (
          <button type="button" className={payButton} onClick={() => {
            preparing.current = null;
            setError("");
            setRetry((value) => value + 1);
          }}>Retry checkout</button>
        ) : (
          <button type="button" onClick={pay} disabled={!prepared || prepared.paid || step !== "ready" || checking} className={payButton}>
            {!prepared ? "Preparing payment…" : prepared.paid ? "Payment confirmed" : step === "paying" ? "Payment in progress…" : step === "confirming" ? "Confirming payment…" : `Pay ₹${prepared.amount.toFixed(2)}`}
          </button>
        )}
        {attempted && !prepared?.paid && <button type="button" onClick={check} disabled={checking} className={otherButton}>
          {checking ? "Checking…" : "Check payment"}
        </button>}
      </div>
      <p role="status" className="text-sm text-neutral-700">{prepared?.paid ? "Payment confirmed. Updating your ticket…" : status || (step === "ready"
        ? testMode ? "Razorpay test checkout" : "Choose your UPI app or scan a QR code in Razorpay checkout."
        : "Waiting for Razorpay to confirm your payment.")}</p>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </div>
  );
}
