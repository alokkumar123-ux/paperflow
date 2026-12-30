"use client";

import { useEffect, useRef, useState } from "react";
import { checkPrintPayment, preparePrintUpi } from "@/lib/print-checkout-client";

const payButton = "rounded-xl bg-[#191919] px-5 py-3 text-sm font-bold text-white hover:bg-neutral-800 disabled:opacity-60";
const otherButton = "rounded-lg border border-neutral-300 px-3 py-2 text-sm font-semibold hover:bg-neutral-50 disabled:opacity-60";
type Preparation = Awaited<ReturnType<typeof preparePrintUpi>>;

export default function PrintUpiCheckout({ orderId, onPaid }: { orderId: string; onPaid?: () => void }) {
  const [prepared, setPrepared] = useState<Preparation>();
  const [app, setApp] = useState<string>();
  const [step, setStep] = useState<"ready" | "paying" | "confirming">("ready");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);
  const preparing = useRef<{ orderId: string; promise: Promise<Preparation> } | null>(null);
  const cancel = useRef<(() => void) | undefined>(undefined);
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
      else setApp(session.apps[0]?.id);
    }).catch((reason: unknown) => {
      if (mounted.current) setError(reason instanceof Error ? reason.message : "Couldn’t prepare payment.");
    });
    return () => { mounted.current = false; };
  }, [orderId, retry]);

  useEffect(() => {
    if (!onPaid) return;
    if (prepared?.paid) {
      onPaid();
      return;
    }
    if (step === "ready") return;
    let active = true;
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        if (await checkPrintPayment(orderId) && active) onPaid();
      } catch {
        // The explicit payment status button reports errors and allows a retry.
      } finally {
        running = false;
      }
    };
    void refresh();
    const interval = window.setInterval(refresh, 4_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [onPaid, orderId, prepared, step]);

  function pay(selectedApp?: string) {
    if (!prepared || prepared.paid || inProgress.current) return;
    inProgress.current = true;
    setStep("paying");
    setStatus("");
    setError("");
    try {
      // Invoke the SDK inside the tap so the mobile browser can open the UPI app.
      cancel.current = prepared.start(selectedApp, (result) => {
        if (!mounted.current) return;
        cancel.current = undefined;
        inProgress.current = false;
        setStep(result === "processing" ? "confirming" : "ready");
        if (result === "failed") setError("The UPI payment didn’t complete. Try again or use a QR code.");
      });
    } catch {
      cancel.current = undefined;
      inProgress.current = false;
      setStep("ready");
      setError("Couldn’t open UPI payment. Try again.");
    }
  }

  async function check() {
    setChecking(true);
    setError("");
    try {
      const paid = await checkPrintPayment(orderId);
      if (paid) { setStep("confirming"); onPaid?.(); }
      setStatus(paid ? "Payment confirmed. Updating your ticket…" : "Razorpay hasn’t confirmed payment yet.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn’t check the payment. Try again.");
    } finally {
      setChecking(false);
    }
  }

  const apps = prepared && !prepared.paid ? prepared.apps : [];
  const testMode = prepared && !prepared.paid && prepared.testMode;
  return (
    <div className="space-y-3 border-b border-neutral-200 p-4 sm:p-5">
      {step === "ready" && apps.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          UPI app
          <select value={app} onChange={(event) => setApp(event.target.value)} className="rounded-lg border border-neutral-400 bg-white px-3 py-2">
            {apps.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!prepared && error ? (
          <button type="button" className={payButton} onClick={() => {
            preparing.current = null;
            setError("");
            setRetry((value) => value + 1);
          }}>Retry checkout</button>
        ) : (
          <button type="button" onClick={() => pay(app)} disabled={!prepared || prepared.paid || step !== "ready"} className={payButton}>
            {!prepared ? "Preparing payment…" : prepared.paid ? "Payment confirmed" : step === "paying" ? "Payment in progress…" : step === "confirming" ? "Confirming payment…" : `Pay ₹${prepared.amount.toFixed(2)}`}
          </button>
        )}
        {step === "ready" && apps.length > 0 && <button type="button" className={otherButton} onClick={() => pay()}>Show UPI QR</button>}
        {step !== "ready" && <button type="button" onClick={check} disabled={checking} className={otherButton}>
          {checking ? "Checking…" : "Check payment"}
        </button>}
        {step === "paying" && !testMode && <button type="button" className={otherButton} onClick={() => cancel.current?.()}>Cancel</button>}
      </div>
      <p role="status" className="text-sm text-neutral-700">{status || (step === "ready"
        ? testMode ? "Razorpay test checkout" : apps.length ? "Approve the payment in your UPI app." : "Scan the payment QR with a UPI app."
        : "Waiting for Razorpay to confirm your payment.")}</p>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
    </div>
  );
}
