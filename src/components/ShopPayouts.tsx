import { useCallback, useEffect, useRef, useState } from "react";
import { Landmark, RefreshCw } from "lucide-react";
import { authPost } from "@/lib/auth-fetch";
import { browserUuid } from "@/lib/browser-uuid";
import { formatCurrency } from "@/lib/utils";

export type PayoutItem = {
  id: string; shopId: string; shopName: string; accountId: string; amount: number; feeReserve: number;
  method?: "manual" | "route"; reference?: string; bank?: { holder: string; number: string; ifsc: string };
  status: "requested" | "approved" | "rejected" | "processing" | "transferred" | "settled" | "review";
  createdAt: number; reason?: string; transferId?: string; providerStatus?: string; settlementStatus?: string;
};

export const payoutStatusLabels: Record<PayoutItem["status"], string> = {
  requested: "Awaiting approval",
  approved: "Approved · awaiting transfer",
  rejected: "Rejected",
  processing: "Processing",
  transferred: "Awaiting bank settlement",
  settled: "Settled",
  review: "Needs administrator review",
};

type Overview = { method?: "manual" | "route"; approved?: boolean; enabled: boolean; linked: boolean; accountId: string | null; available: number | null; requests: PayoutItem[] };

export default function ShopPayouts({ shopId }: { shopId: string }) {
  const [data, setData] = useState<Overview>();
  const [amount, setAmount] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ amount: number; id: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authPost("/api/payouts", { action: "overview", shopId });
      setData(await response.json());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load payouts.");
      setData(undefined);
    } finally { setLoading(false); }
  }, [shopId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const paise = /^\d+(\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : 0;
  const canRequest = !!data?.enabled && paise >= 100 && paise <= (data.available ?? 0) && !sending && !loading;
  const pending = data?.requests.filter((item) => ["requested", "approved", "processing", "transferred", "review"].includes(item.status)).reduce((total, item) => total + item.amount, 0);
  const withdrawn = data?.requests.filter((item) => item.status === "settled").reduce((total, item) => total + item.amount, 0);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canRequest) return;
    if (attempt.current?.amount !== paise) attempt.current = { amount: paise, id: browserUuid() };
    setSending(true);
    setError("");
    setNotice("");
    try {
      await authPost("/api/payouts", { action: "request", shopId, requestId: attempt.current.id, amount: paise });
      attempt.current = null;
      setAmount("");
      setNotice("Payout requested. PaperFlow will review your request.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not request payout. Try again.");
    } finally { setSending(false); }
  }

  return (
    <section aria-labelledby="shop-payouts-title" className="space-y-4 rounded-xl border-2 border-neutral-900 bg-white p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Landmark size={22} className="shrink-0 text-[#a62e10]" />
          <h3 id="shop-payouts-title" className="font-black">Wallet &amp; payouts</h3>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading || sending} className="flex items-center gap-2 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-bold disabled:opacity-60">
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          { title: "Available to request", amount: data?.available },
          { title: "Pending payouts", amount: pending },
          { title: "Settled payouts", amount: withdrawn },
        ].map((item) => (
          <div key={item.title} className="rounded-lg border border-neutral-200 bg-neutral-50 p-3">
            <p className="text-sm font-bold text-neutral-700">{item.title}</p>
            <p className="mt-1 font-mono text-xl font-black">{item.amount == null ? "—" : formatCurrency(item.amount / 100)}</p>
          </div>
        ))}
      </div>
      {data?.enabled ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[150px] flex-1 flex-col gap-1 text-sm font-bold">
            Payout amount (₹)
            <input inputMode="decimal" value={amount} onChange={(event) => { setAmount(event.target.value); }} placeholder="0.00"
              disabled={sending} className="rounded-lg border border-neutral-400 px-3 py-2" />
          </label>
          <button type="button" disabled={!data.available || sending} onClick={() => setAmount(((data.available ?? 0) / 100).toFixed(2))}
            className="rounded-lg border border-neutral-900 px-3 py-2 text-sm font-bold disabled:opacity-50">Max</button>
          <button type="submit" disabled={!canRequest} className="rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {sending ? "Requesting…" : "Request payout"}
          </button>
        </form>
      ) : data && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {data.method === "manual" ? (data.approved ? "Ask your PaperFlow administrator to verify your bank details." : "Manual payouts are awaiting written Razorpay approval.") : (data.linked ? "Payouts are awaiting Razorpay Route activation or account verification." : "Ask your PaperFlow administrator to connect your verified Razorpay linked account.")}
        </p>
      )}
      {data?.accountId && <p className="text-xs text-neutral-600">{data.method === "manual" ? "Bank account ending" : "Linked account ending"} {data.accountId.slice(-6)}</p>}
      <p className="text-xs text-neutral-600">Available earnings reflect confirmed live payments, gateway fees, refunds and payout reserves. {data?.method === "manual" ? "Approved payouts are transferred by the administrator after bank settlement." : "Bank settlement follows Razorpay’s schedule."}</p>
      {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div className="border-t border-neutral-200 pt-3">
        <h4 className="mb-2 text-sm font-black">Payout history</h4>
        {data?.requests.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[430px] text-left text-sm">
              <thead><tr className="text-neutral-500"><th className="p-2">Requested</th><th className="p-2">Amount</th><th className="p-2">Status</th></tr></thead>
              <tbody>{data.requests.map((item) => (
                <tr key={item.id} className="border-t border-neutral-200">
                  <td className="p-2">{new Date(item.createdAt).toLocaleDateString("en-IN")}</td>
                  <td className="p-2 font-mono font-bold">{formatCurrency(item.amount / 100)}</td>
                  <td className="p-2"><span className="font-semibold">{payoutStatusLabels[item.status]}</span>{item.reference && <p className="text-xs text-neutral-600">UTR: {item.reference}</p>}{item.reason && <p className="text-xs text-neutral-600">{item.reason}</p>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <p className="text-sm text-neutral-500">{loading ? "Loading payouts…" : "No payout requests yet."}</p>}
      </div>
    </section>
  );
}
