import { useEffect, useState } from "react";
import { ExternalLink, Landmark } from "lucide-react";
import { formatCurrency } from "@/lib/utils";

type PaymentOrder = {
  id: string;
  ticketNumber: string;
  amount: number;
  status: string;
  paymentStatus: "unpaid" | "paid_offline" | "paid_online";
  paymentMode?: "online";
};

const paymentStatuses = [
  { key: "paid_online", label: "Online payments", detail: "Gross total recorded for paid online orders." },
  { key: "paid_offline", label: "Cash recorded", detail: "Cash confirmed at the counter." },
  { key: "unpaid", label: "Unpaid orders", detail: "Order totals still marked unpaid." },
] as const;

const paymentLabels: Record<PaymentOrder["paymentStatus"], string> = {
  paid_online: "Paid online",
  paid_offline: "Cash confirmed",
  unpaid: "Unpaid",
};

export default function ShopPayments({ shopId, orders, loading, loadError, confirmingOrderId, onConfirmCash }: {
  shopId: string;
  orders: PaymentOrder[];
  loading: boolean;
  loadError: boolean;
  confirmingOrderId: string | null;
  onConfirmCash: (orderId: string) => Promise<void>;
}) {
  const [onlineCheckout, setOnlineCheckout] = useState<boolean | "error" | null>(null);
  const [filter, setFilter] = useState<"all" | PaymentOrder["paymentStatus"]>("all");
  const [visibleCount, setVisibleCount] = useState(25);

  useEffect(() => {
    const controller = new AbortController();
    async function loadCheckoutStatus() {
      try {
        const response = await fetch(`/api/shops/${encodeURIComponent(shopId)}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Unable to load checkout status");
        const shop = await response.json();
        if (!controller.signal.aborted) setOnlineCheckout(shop.onlineCheckout === true);
      } catch {
        if (!controller.signal.aborted) setOnlineCheckout("error");
      }
    }
    void loadCheckoutStatus();
    return () => controller.abort();
  }, [shopId]);

  const totals = { paid_online: 0, paid_offline: 0, unpaid: 0 };
  for (const order of orders) {
    if (Number.isFinite(order.amount)) totals[order.paymentStatus] += Math.round(order.amount * 100);
  }
  const matchingOrders = orders.filter((order) => filter === "all" || order.paymentStatus === filter);

  return (
    <section aria-labelledby="shop-payments-title" className="space-y-5">
      <div>
        <h2 id="shop-payments-title" className="text-xl font-black">Payments</h2>
        <p className="mt-1 text-sm text-neutral-600">Track payments for this shop’s print orders.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {paymentStatuses.map(({ key, label, detail }) => (
          <div key={key} className="rounded-xl border-2 border-neutral-900 bg-white p-4 shadow-[3px_3px_0px_#191919]">
            <h3 className="text-sm font-bold">{label}</h3>
            <p className="my-1 font-mono text-2xl font-black tabular-nums">
              {loading || loadError ? "—" : formatCurrency(totals[key] / 100)}
            </p>
            <p className="text-sm text-neutral-600">{detail}</p>
          </div>
        ))}
      </div>

      <section aria-labelledby="shop-settlements-title" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border-2 border-neutral-900 bg-white p-4">
        <div className="flex gap-3">
          <Landmark size={22} className="mt-0.5 shrink-0 text-[#a62e10]" />
          <div>
            <h3 id="shop-settlements-title" className="font-black">Wallet &amp; payouts</h3>
            <p className="mt-1 text-sm text-neutral-600">
              View your available balance, bank account, and settlement history in Razorpay.
              {" "}PaperFlow tracks order totals. Test payments, fees, and refunds can affect how those totals compare with bank deposits.
            </p>
            {onlineCheckout !== true && (
              <p role="status" className="mt-2 text-sm font-semibold text-neutral-700">
                {onlineCheckout === null ? "Checking online checkout…" : onlineCheckout === "error"
                  ? "Could not check this shop’s online checkout status."
                  : "Online checkout is disabled for this shop."}
              </p>
            )}
          </div>
        </div>
        {onlineCheckout === true && (
          <a href="https://dashboard.razorpay.com/" target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border-2 border-neutral-900 bg-white px-3 py-2 text-sm font-bold hover:bg-neutral-100">
            Open Razorpay <ExternalLink size={15} aria-hidden="true" />
          </a>
        )}
      </section>

      <section aria-labelledby="shop-payment-history" className="overflow-hidden rounded-xl border-2 border-neutral-900 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 p-4">
          <h3 id="shop-payment-history" className="font-black">Order payments</h3>
          <label className="flex items-center gap-2 text-sm font-semibold">
            Status
            <select value={filter} onChange={(event) => {
              setFilter(event.target.value as typeof filter);
              setVisibleCount(25);
            }} className="rounded-lg border border-neutral-400 bg-white px-2 py-1.5 font-normal">
              <option value="all">All payments</option>
              {paymentStatuses.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
        {loading || loadError || !matchingOrders.length ? (
          <p role="status" className="p-4 text-sm text-neutral-600">
            {loadError ? "Could not load this shop’s order payments." : loading ? "Loading order payments…" : "No orders match this payment status."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-neutral-50 text-neutral-700">
                <tr>
                  <th scope="col" className="px-4 py-2">Ticket</th>
                  <th scope="col" className="px-4 py-2">Method</th>
                  <th scope="col" className="px-4 py-2 text-right">Order total</th>
                  <th scope="col" className="px-4 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {matchingOrders.slice(0, visibleCount).map((order) => {
                  const online = order.paymentMode === "online" || order.paymentStatus === "paid_online";
                  const canConfirmCash = !online && order.paymentStatus === "unpaid" && order.status !== "completed";
                  return (
                    <tr key={order.id}>
                      <th scope="row" className="px-4 py-3 font-mono font-bold">{order.ticketNumber}</th>
                      <td className="px-4 py-3">{online ? "Online" : "Cash"}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatCurrency(order.amount)}</td>
                      <td className="px-4 py-3">
                        {canConfirmCash ? (
                          <button type="button" aria-label={`Confirm cash for ${order.ticketNumber}`}
                            disabled={confirmingOrderId !== null} onClick={() => void onConfirmCash(order.id)}
                            className="rounded-md border border-amber-400 bg-amber-50 px-2 py-1 font-semibold text-amber-900 disabled:opacity-60">
                            {confirmingOrderId === order.id ? "Confirming…" : "Confirm cash"}
                          </button>
                        ) : paymentLabels[order.paymentStatus]}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && !loadError && matchingOrders.length > visibleCount && (
          <button type="button" onClick={() => setVisibleCount((count) => count + 25)}
            className="m-4 rounded-lg border border-neutral-900 px-3 py-2 text-sm font-bold hover:bg-neutral-100">
            Show more orders
          </button>
        )}
      </section>
    </section>
  );
}
