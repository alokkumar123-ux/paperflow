import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Wallet } from "lucide-react";
import { authPost } from "@/lib/auth-fetch";
import { payoutStatusLabels, type PayoutItem } from "@/components/ShopPayouts";
import { formatCurrency } from "@/lib/utils";

type Account = { shopId: string; accountId: string; productId: string; name?: string; bank?: PayoutItem["bank"] };
type Data = { enabled: boolean; route: boolean; manual: boolean; accounts: Account[]; requests: PayoutItem[] };
type Shop = { id: string; name: string };

export default function AdminPayouts({ shops }: { shops: Shop[] }) {
  const [data, setData] = useState<Data>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [shopId, setShopId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [productId, setProductId] = useState("");
  const [filter, setFilter] = useState("requested");
  const [choice, setChoice] = useState<{ request: PayoutItem; action: "approve" | "reject" | "complete" }>();
  const [reason, setReason] = useState("");
  const [holder, setHolder] = useState("");
  const [bankNumber, setBankNumber] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [verified, setVerified] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await authPost("/api/admin/payouts", { action: "list" });
      setData(await response.json());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not load payout requests.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  function selectShop(value: string) {
    const existing = data?.accounts.find((item) => item.shopId === value);
    setShopId(value);
    setAccountId(existing?.accountId ?? "");
    setProductId(existing?.productId ?? "");
    setHolder(existing?.bank?.holder ?? "");
    setBankNumber(existing?.bank?.number ?? "");
    setIfsc(existing?.bank?.ifsc ?? "");
    setVerified(false);
  }

  async function link(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await authPost("/api/admin/payouts", data?.route ? { action: "link", shopId, accountId: accountId.trim(), productId: productId.trim() } : { action: "bank", shopId, holder, number: bankNumber, ifsc, verified });
      setNotice(data?.route ? "The activated Razorpay linked account is connected to this shop." : "Verified bank details saved.");
      setVerified(false);
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not link the account.");
    } finally { setBusy(false); }
  }

  async function decide(action: "approve" | "reject" | "complete" | "refresh", id: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await authPost("/api/admin/payouts", { action, id, reason, confirmed });
      setNotice(action === "reject" ? "Request rejected and reserved earnings released." : action === "complete" ? "Bank transfer recorded." : action === "approve" ? "Payout approved." : "Transfer status refreshed.");
      setChoice(undefined);
      setReason("");
      setConfirmed(false);
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not update the payout.");
      setChoice(undefined);
      await refresh();
    } finally { setBusy(false); }
  }

  const requests = data?.requests.filter((item) => filter === "all" || item.status === filter) ?? [];
  const field = "block w-full rounded-lg border border-neutral-400 bg-white px-3 py-2 text-sm font-normal";
  const button = "rounded-lg border border-neutral-900 bg-white px-3 py-2 text-sm font-bold hover:bg-neutral-100 disabled:opacity-50";
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2"><Wallet size={22} /><h2 className="text-xl font-black">Shop payouts</h2></div>
        <button type="button" disabled={loading || busy} onClick={() => { setError(""); void refresh(); }} className={button + " flex items-center gap-2"}>
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>
      {data && !data.enabled && <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Manual payouts await written Razorpay approval. You can prepare verified bank details in the meantime.</p>}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}

      <section aria-labelledby="payout-accounts-title" className="space-y-3 rounded-xl border-2 border-neutral-900 bg-white p-4 sm:p-5">
        <h3 id="payout-accounts-title" className="font-black">{data?.route ? "Linked accounts" : "Verified bank accounts"}</h3>
        <p className="text-sm text-neutral-600">{data?.route ? "Enter the activated Route linked account and product IDs." : "Confirm the bank details directly with the shop owner and independently verify the destination before saving."}</p>
        <form onSubmit={link} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_auto]">
          <label className="space-y-1 text-sm font-bold">Shop
            <select className={field} required value={shopId} onChange={(event) => selectShop(event.target.value)} disabled={busy || loading}>
              <option value="">Choose a shop</option>
              {shops.map((shop) => <option key={shop.id} value={shop.id}>{shop.name} ({shop.id.slice(-6)})</option>)}
            </select>
          </label>
          {data?.route ? <>
          <label className="space-y-1 text-sm font-bold">Linked account ID
            <input className={field} required placeholder="acc_…" value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={busy} />
          </label>
          <label className="space-y-1 text-sm font-bold">Route product ID
            <input className={field} required placeholder="acc_prd_…" value={productId} onChange={(event) => setProductId(event.target.value)} disabled={busy} />
          </label>
          </> : <>
            <label className="space-y-1 text-sm font-bold">Account holder<input className={field} required value={holder} onChange={(e) => setHolder(e.target.value)} /></label>
            <label className="space-y-1 text-sm font-bold">Bank account number<input className={field} required inputMode="numeric" value={bankNumber} onChange={(e) => setBankNumber(e.target.value)} /></label>
            <label className="space-y-1 text-sm font-bold">IFSC<input className={field} required value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /> I independently verified these bank details.</label>
          </>}
          <button className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50" disabled={busy || !shopId || (data?.route ? !accountId || !productId : !holder || !bankNumber || !ifsc || !verified)}>
            {data?.route ? "Verify & link" : "Save bank details"}
          </button>
        </form>
        {data?.accounts.length ? (
          <ul className="divide-y divide-neutral-200">
            {data.accounts.map((account) => (
              <li key={account.shopId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="font-semibold">{shops.find((shop) => shop.id === account.shopId)?.name ?? account.shopId} {account.name && <span className="font-normal text-neutral-600">· {account.name}</span>}</span>
                <span className="font-mono text-xs">{data?.route ? account.accountId : account.bank ? "Bank ending " + account.bank.number.slice(-4) : "Bank not configured"}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-neutral-500">No shops linked yet.</p>}
      </section>

      <section aria-labelledby="payout-requests-title" className="overflow-hidden rounded-xl border-2 border-neutral-900 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 p-4">
          <h3 id="payout-requests-title" className="font-black">Payout requests</h3>
          <label className="flex items-center gap-2 text-sm font-bold">Status
            <select className={field} value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="all">All requests</option>
              {Object.entries(payoutStatusLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </label>
        </div>
        {requests.length ? <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-neutral-50 text-neutral-600"><tr>
              <th className="p-3">Shop / destination</th><th className="p-3">Requested</th><th className="p-3">Amount</th><th className="p-3">Status</th><th className="p-3">Actions</th>
            </tr></thead>
            <tbody className="divide-y divide-neutral-200">{requests.map((item) => (
              <tr key={item.id}>
                <td className="p-3 font-bold">{item.shopName}<p className="font-mono text-xs font-normal text-neutral-600">{item.accountId}</p>{item.bank && <p className="text-xs font-normal">{item.bank.holder} · {item.bank.ifsc}</p>}</td>
                <td className="p-3">{new Date(item.createdAt).toLocaleDateString("en-IN")}</td>
                <td className="p-3 font-mono font-bold">{formatCurrency(item.amount / 100)}<p className="font-sans text-xs font-normal text-neutral-600">Fee reserve {formatCurrency(item.feeReserve / 100)}</p></td>
                <td className="p-3"><p className="font-semibold">{payoutStatusLabels[item.status]}</p>{item.reference && <p className="font-mono text-xs">UTR: {item.reference}</p>}{item.transferId && <p className="font-mono text-xs text-neutral-500">{item.transferId}</p>}{item.reason && <p className="max-w-[250px] whitespace-normal text-xs text-neutral-600">{item.reason}</p>}</td>
                <td className="p-3"><div className="flex flex-wrap gap-2">
                  {item.status === "requested" && <>
                    <button disabled={busy || !(item.method === "manual" ? data?.manual : data?.route)} onClick={() => { setChoice({ request: item, action: "approve" }); setReason(""); setConfirmed(false); }} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">Approve</button>
                    <button disabled={busy} onClick={() => { setChoice({ request: item, action: "reject" }); setReason(""); }} className={button}>Reject</button>
                  </>}
                  {item.method === "manual" && item.status === "approved" && <button disabled={busy || !data?.manual} onClick={() => { setChoice({ request: item, action: "complete" }); setReason(""); setConfirmed(false); }} className={button}>Record transfer</button>}
                  {item.status === "processing" && !item.transferId && <button disabled={busy || !data?.route} onClick={() => setChoice({ request: item, action: "approve" })} className={button}>Retry approval</button>}
                  {item.transferId && item.status !== "rejected" && <button disabled={busy || !data?.route} onClick={() => void decide("refresh", item.id)} className={button}>Check transfer</button>}
                </div></td>
              </tr>
            ))}</tbody>
          </table>
        </div> : <p className="p-4 text-sm text-neutral-600">{loading ? "Loading requests…" : "No payout requests match this status."}</p>}
      </section>

      {choice && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="decide-payout-title" className="w-full max-w-md space-y-3 rounded-xl border-2 border-neutral-900 bg-white p-5">
            <h3 id="decide-payout-title" className="text-lg font-black">{choice.action === "approve" ? "Approve payout" : choice.action === "complete" ? "Record bank transfer" : "Reject payout"}</h3>
            <p className="text-sm">{choice.request.shopName} · <strong>{formatCurrency(choice.request.amount / 100)}</strong></p>
            {choice.request.method === "manual" && choice.action !== "reject" ? <>
              <p className="text-sm">Transfer destination: {choice.request.bank?.holder} · {choice.request.bank?.number} · {choice.request.bank?.ifsc}</p>
              {choice.action === "complete" && <label className="block text-sm font-bold">Bank transfer reference / UTR<input className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {choice.action === "approve" ? "I confirmed the funds have settled in our bank and are available for this payout." : "I confirmed the bank transfer succeeded for this amount and destination."}</label>
            </> : choice.action === "approve" ? <p className="text-sm text-neutral-700">Razorpay will transfer this amount to {choice.request.accountId}. Confirm the destination and amount before proceeding.</p>
              : <label className="block text-sm font-bold">Reason for rejection<textarea value={reason} onChange={(event) => setReason(event.target.value)} maxLength={400} className={field + " mt-1"} /></label>}
            <div className="flex justify-end gap-2">
              <button disabled={busy} onClick={() => setChoice(undefined)} className={button}>Cancel</button>
              <button disabled={busy || ((choice.action === "reject" || choice.action === "complete") && !reason.trim()) || (choice.request.method === "manual" && choice.action !== "reject" && !confirmed)} onClick={() => void decide(choice.action, choice.request.id)}
                className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? "Working…" : "Confirm " + choice.action}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
