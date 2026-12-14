"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { ArrowLeft, ArrowUpRight, FileText, Image as ImageIcon, Loader2, MessageCircle, Printer, Trash2 } from "lucide-react";
import { db } from "@/lib/firebase";
import { authFetch, authPost } from "@/lib/auth-fetch";
import { collections } from "@/lib/collections";
import { selectedPrintPages } from "@/lib/order-selection";
import { calculatePrice, formatCurrency, formatFileSize } from "@/lib/utils";
import ConnectWhatsApp, { type WhatsAppSignup } from "@/components/ConnectWhatsApp";

const endpoint = "/api/whatsapp/inbox";
const field = "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-[#191919]";
const secondary = "inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-bold hover:bg-neutral-100 disabled:opacity-50";

interface Attachment {
  id: string;
  status: "ready" | "unsupported" | "discarding";
  name: string;
  sender: string;
  senderName: string;
  caption: string;
  sentAt: number;
  size?: number;
  format?: "pdf" | "image";
  totalPages?: number;
  error?: string;
}

type OrderResult = { orderId: string; ticketNumber: string };
type Rates = { rateBw: number; rateColor: number; duplexDiscount: number };

export function useWhatsAppInbox(shopId: string | undefined) {
  const [items, setItems] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [connection, setConnection] = useState<{ shopId: string; configured: boolean; number?: string; signup: WhatsAppSignup | null }>();
  const currentConnection = connection?.shopId === shopId ? connection : undefined;

  useEffect(() => {
    if (!shopId) return;
    let active = true;
    void authFetch(`${endpoint}?${new URLSearchParams({ shopId })}`).then((response) => response.json())
      .then((result) => { if (active) setConnection({ ...result, shopId }); })
      .catch(() => { if (active) setConnection(undefined); });
    return () => { active = false; };
  }, [shopId, retry]);

  useEffect(() => {
    if (!shopId) return;
    setError("");
    const list = collection(db, collections.whatsappInbox, shopId, collections.whatsappAttachments);
    return onSnapshot(query(list, orderBy("receivedAt", "desc"), limit(pageSize)), (snapshot) => {
      setItems(snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id } as Attachment)));
      setLoading(false);
    }, () => {
      setLoading(false);
      setError("Couldn’t load WhatsApp files. Try again.");
    });
  }, [shopId, retry, pageSize]);

  return { items, loading, error, connection: currentConnection, hasMore: items.length === pageSize,
    setConnectedNumber: (number: string) => setConnection((current) =>
      current?.shopId === shopId && current ? { ...current, configured: true, number } : current),
    retry: () => { setLoading(true); setRetry((value) => value + 1); },
    loadMore: () => setPageSize((value) => value + 25) };
}

export default function WhatsAppInbox({ shopId, inbox, rates, onCreated }: {
  shopId: string;
  inbox: ReturnType<typeof useWhatsAppInbox>;
  rates: Rates;
  onCreated: (order: OrderResult) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const selected = inbox.items.find((item) => item.id === selectedId);
  const connection = inbox.connection;

  return (
    <section aria-labelledby="whatsapp-inbox-title" className="overflow-hidden rounded-xl border-2 border-[#191919] bg-white shadow-[5px_5px_0px_#191919]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-4">
        <h2 id="whatsapp-inbox-title" className="flex items-center gap-2 text-lg font-black"><MessageCircle className="text-emerald-700" size={22} /> WhatsApp Inbox</h2>
        {connection && <span className={`rounded-full px-3 py-1 text-xs font-bold ${connection.configured ? "bg-emerald-50 text-emerald-800" : "bg-neutral-100 text-neutral-600"}`}>
          {connection.number ? `Connected · ${connection.number}` : connection.configured ? "Intake configured" : "Setup required"}
        </span>}
      </header>
      {connection?.signup && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-5 py-4">
          <p className="max-w-md text-sm text-neutral-700">
            {connection.number ? "New PDFs and photos sent to this number appear in your inbox."
              : "Connect your WhatsApp Business number through Meta to receive PDFs and photos here."}
          </p>
          <ConnectWhatsApp key={shopId} shopId={shopId} signup={connection.signup} connected={!!connection.number} onConnected={inbox.setConnectedNumber} />
        </div>
      )}
      {inbox.error ? <div className="space-y-3 p-6"><p role="alert" className="text-sm text-red-800">{inbox.error}</p><button type="button" className={secondary} onClick={inbox.retry}>Try again</button></div>
        : inbox.loading ? <p role="status" className="flex items-center gap-2 p-6 text-sm text-neutral-600"><Loader2 size={16} className="animate-spin" /> Loading WhatsApp inbox…</p>
        : !inbox.items.length ? <div className="mx-auto max-w-md space-y-2 px-6 py-14 text-center">
          <MessageCircle size={35} className="mx-auto mb-3 text-emerald-700" />
          <h3 className="font-black">{connection?.configured === false ? "Connect the shop’s WhatsApp number" : "No files to review"}</h3>
          <p className="text-sm text-neutral-600">{connection?.configured === false
            ? connection.signup ? "Have your WhatsApp Business phone ready to approve the connection." : "WhatsApp signup hasn’t been enabled for this shop."
            : "New PDFs and photos sent to the connected shop number will appear here."}</p>
        </div> : (
          <div className="grid lg:grid-cols-[minmax(250px,320px)_minmax(0,1fr)]">
            <div className={`min-w-0 border-neutral-200 lg:block lg:border-r ${selected ? "hidden" : ""}`}>
              <ul aria-label="Incoming files" className="divide-y divide-neutral-100 lg:max-h-[44rem] lg:overflow-auto">
                {inbox.items.map((item) => {
                  const Icon = item.format === "image" ? ImageIcon : FileText;
                  return <li key={item.id}>
                    <button type="button" aria-pressed={selected?.id === item.id} onClick={() => setSelectedId(item.id)}
                      className={`flex w-full items-start gap-3 border-l-4 px-4 py-3.5 text-left transition-colors hover:bg-emerald-50/60 ${selected?.id === item.id ? "border-emerald-700 bg-emerald-50" : "border-transparent"}`}>
                      <span className="rounded-lg bg-emerald-50 p-2 text-emerald-800"><Icon size={18} /></span>
                      <span className="min-w-0 flex-1">
                        <span title={item.name} className="block truncate text-sm font-bold">{item.name}</span>
                        <span className="mt-0.5 block truncate text-xs text-neutral-600">{item.senderName || item.sender}</span>
                        <span className="mt-1 block text-xs text-neutral-600">{item.status === "unsupported" ? "Needs a new file" : new Date(item.sentAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
                      </span>
                    </button>
                  </li>;
                })}
              </ul>
              {inbox.hasMore && <button type="button" onClick={inbox.loadMore} className="w-full border-t p-3 text-sm font-bold hover:bg-neutral-50">Load more files</button>}
            </div>
            {selected ? <AttachmentReview key={selected.id} item={selected} shopId={shopId} rates={rates} onCreated={onCreated} onBack={() => setSelectedId(undefined)} />
              : <div className="hidden min-h-[24rem] place-content-center p-8 text-center text-sm text-neutral-600 lg:grid">Select a file to see its preview and print settings.</div>}
          </div>
        )}
    </section>
  );
}

function AttachmentReview({ item, shopId, rates, onCreated, onBack }: {
  item: Attachment; shopId: string; rates: Rates; onCreated: (order: OrderResult) => void; onBack: () => void;
}) {
  const [url, setUrl] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [reload, setReload] = useState(0);
  const [copies, setCopies] = useState("1");
  const [color, setColor] = useState<"bw" | "color">("bw");
  const [sides, setSides] = useState<"single" | "duplex">("single");
  const [pageRange, setPageRange] = useState("");
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState<"create-order" | "discard">();
  const actionLock = useRef(false);
  const totalPages = item.totalPages ?? 1;
  const selection = selectedPrintPages(pageRange, totalPages);
  const copyCount = Number(copies);
  const valid = !!selection && Number.isInteger(copyCount) && copyCount >= 1 && copyCount <= 100;
  const price = valid ? calculatePrice(rates.rateBw, rates.rateColor, rates.duplexDiscount, color, sides, selection.pageCount, copyCount).total : null;

  useEffect(() => {
    if (item.status !== "ready") return;
    const controller = new AbortController();
    let objectUrl = "";
    setUrl("");
    setPreviewError("");
    void authFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview", shopId, id: item.id }), signal: controller.signal })
      .then((response) => response.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!controller.signal.aborted) setPreviewError("Couldn’t open the preview."); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [shopId, item.id, item.status, reload]);

  async function submit(action: "create-order" | "discard") {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(action);
    setError("");
    try {
      const response = await authPost(endpoint, { shopId, id: item.id, action, copies: copyCount, color, sides, pageRange });
      if (action === "create-order") onCreated(await response.json());
      else onBack();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Something went wrong. Try again.");
    } finally {
      actionLock.current = false;
      setBusy(undefined);
    }
  }

  function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid) void submit("create-order");
  }

  return (
    <div className="min-w-0 space-y-4 p-4 sm:p-5">
      <button type="button" onClick={onBack} className={`${secondary} lg:hidden`}><ArrowLeft size={16} /> Back to inbox</button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-lg font-black">{item.name}</h3>
          <p className="mt-1 break-words text-sm text-neutral-600">{[item.senderName, item.sender, item.size && formatFileSize(item.size)].filter(Boolean).join(" · ")}</p>
        </div>
        {item.status !== "discarding" && <button type="button" disabled={!!busy} onClick={() => setConfirmDiscard(true)} className={secondary} aria-label="Remove attachment"><Trash2 size={16} /></button>}
      </div>
      {item.caption && <p className="whitespace-pre-wrap break-words rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-950">{item.caption}</p>}
      {(confirmDiscard || item.status === "discarding") && <div className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm">
        <p className="mr-auto text-red-900">Remove this attachment from PaperFlow?</p>
        {item.status !== "discarding" && <button type="button" className={secondary} disabled={!!busy} onClick={() => setConfirmDiscard(false)}>Cancel</button>}
        <button type="button" className="rounded-lg bg-red-800 px-3 py-2 font-bold text-white disabled:opacity-60" disabled={!!busy}
          onClick={() => void submit("discard")}>{busy === "discard" ? "Removing…" : "Remove file"}</button>
      </div>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {item.status === "unsupported" && <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-950">{item.error}</p>}
      {item.status === "ready" && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_250px]">
          <div className="space-y-2">
            <div className="grid min-h-52 place-items-center overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 sm:min-h-80">
              {previewError ? <div className="space-y-2 p-4 text-center text-sm"><p role="alert">{previewError}</p><button type="button" className={secondary} onClick={() => setReload((value) => value + 1)}>Retry preview</button></div>
                : !url ? <p role="status" className="flex items-center gap-2 p-4 text-sm text-neutral-600"><Loader2 size={16} className="animate-spin" /> Opening preview…</p>
                : item.format === "image" ? <img src={url} alt={item.name} className="max-h-[32rem] max-w-full object-contain" onError={() => setPreviewError("Couldn’t open the preview.")} />
                  : <iframe src={url} title={`PDF preview of ${item.name}`} className="h-[clamp(20rem,55vh,36rem)] w-full border-0" />}
            </div>
            {url && <a className="inline-flex items-center gap-1 text-sm font-bold underline" href={url} target="_blank" rel="noreferrer">Open file <ArrowUpRight size={14} /></a>}
          </div>
          <form onSubmit={createOrder} className="space-y-3 rounded-xl border border-neutral-200 p-4">
            <h4 className="font-black">Print settings</h4>
            <fieldset disabled={!!busy || confirmDiscard} className="grid grid-cols-2 gap-3 xl:grid-cols-1">
              <label className="space-y-1 text-sm font-bold">Copies<input className={field} type="number" min={1} max={100} required value={copies} onChange={(event) => setCopies(event.target.value)} /></label>
              <label className="space-y-1 text-sm font-bold">Color<select className={field} value={color} onChange={(event) => setColor(event.target.value === "color" ? "color" : "bw")}><option value="bw">Black &amp; white</option><option value="color">Color</option></select></label>
              <label className="space-y-1 text-sm font-bold">Sides<select className={field} value={sides} onChange={(event) => setSides(event.target.value === "duplex" ? "duplex" : "single")}><option value="single">Single-sided</option><option value="duplex">Double-sided</option></select></label>
              {totalPages > 1 && <label className="space-y-1 text-sm font-bold">Pages <span className="font-normal text-neutral-500">({totalPages} total)</span><input className={field} value={pageRange} maxLength={2000} placeholder="All pages" aria-invalid={!selection} onChange={(event) => setPageRange(event.target.value)} /></label>}
            </fieldset>
            {!selection && <p className="text-sm text-red-800">Enter pages from 1 to {totalPages}. Use a hyphen for a range.</p>}
            {price !== null && <div className="flex items-center justify-between gap-2 border-t border-neutral-200 pt-3 text-sm"><span>{selection?.pageCount} {selection?.pageCount === 1 ? "page" : "pages"} × {copyCount}</span><strong className="text-base">{formatCurrency(price)}</strong></div>}
            <button type="submit" disabled={!valid || !!busy || confirmDiscard} className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#191919] px-3 py-3 text-sm font-bold text-white hover:bg-neutral-700 disabled:opacity-50">
              {busy === "create-order" ? <Loader2 size={17} className="animate-spin" /> : <Printer size={17} />} {busy === "create-order" ? "Creating order…" : "Create order & open layout"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
