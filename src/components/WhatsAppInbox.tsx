"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { ArrowLeft, ArrowUpRight, FileText, Image as ImageIcon, Loader2, MessageCircle, Printer, Trash2, UserRound } from "lucide-react";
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
  status: "ready" | "unsupported" | "discarding" | "converted";
  name: string;
  sender: string;
  senderName: string;
  caption: string;
  sentAt: number;
  size?: number;
  format?: "pdf" | "image";
  totalPages?: number;
  error?: string;
  ticketNumber?: string;
}

type Conversation = { sender: string; name: string; files: Attachment[] };
type OrderResult = { orderId: string; ticketNumber: string };
type Rates = { rateBw: number; rateColor: number; duplexDiscount: number };

function groupConversations(items: Attachment[]) {
  const conversations = new Map<string, Conversation>();
  for (const file of [...items].sort((first, second) => first.sentAt - second.sentAt)) {
    const existing = conversations.get(file.sender);
    if (existing) {
      existing.files.push(file);
      if (file.senderName) existing.name = file.senderName;
    } else {
      conversations.set(file.sender, { sender: file.sender, name: file.senderName || file.sender, files: [file] });
    }
  }
  return [...conversations.values()].sort((first, second) => second.files.at(-1)!.sentAt - first.files.at(-1)!.sentAt);
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fileTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

function SenderAvatar({ name, sender }: Pick<Conversation, "name" | "sender">) {
  const initials = name === sender ? "" : name.split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join("").toUpperCase();
  return <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-100 text-xs font-black text-emerald-900">
    {initials || <UserRound size={17} />}
  </span>;
}

export function useWhatsAppInbox(shopId: string | undefined) {
  const [snapshotState, setSnapshotState] = useState<{ shopId: string; items: Attachment[]; hasMore: boolean }>();
  const items = snapshotState?.shopId === shopId ? snapshotState?.items ?? [] : [];
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [loadingMore, setLoadingMore] = useState(false);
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
      const files = snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id } as Attachment));
      setSnapshotState({
        shopId,
        items: files.filter((file) => file.sender && file.name && Number.isFinite(file.sentAt)),
        hasMore: snapshot.size === pageSize,
      });
      setLoading(false);
      setLoadingMore(false);
    }, () => {
      setLoading(false);
      setLoadingMore(false);
      setError("Couldn’t load WhatsApp files. Try again.");
    });
  }, [shopId, retry, pageSize]);

  return { items, loading, error, connection: currentConnection, loadingMore,
    hasMore: snapshotState?.shopId === shopId && !!snapshotState?.hasMore,
    setConnectedNumber: (number: string) => setConnection((current) =>
      current?.shopId === shopId && current ? { ...current, configured: true, number } : current),
    retry: () => { setLoading(true); setRetry((value) => value + 1); },
    loadMore: () => { setLoadingMore(true); setPageSize((value) => value + 25); } };
}

export default function WhatsAppInbox({ shopId, inbox, rates, onCreated }: {
  shopId: string;
  inbox: ReturnType<typeof useWhatsAppInbox>;
  rates: Rates;
  onCreated: (order: OrderResult) => void;
}) {
  const [sender, setSender] = useState<string>();
  const [selectedId, setSelectedId] = useState<string>();
  const conversations = useMemo(() => groupConversations(inbox.items), [inbox.items]);
  const active = conversations.find((conversation) => conversation.sender === sender);
  const selected = active?.files.find((file) => file.id === selectedId && file.status !== "converted");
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
          <div className="grid h-[clamp(30rem,72dvh,48rem)] min-w-0 lg:grid-cols-[minmax(15rem,19rem)_minmax(0,1fr)]">
            <aside aria-label="Conversations" className={`min-h-0 min-w-0 overflow-y-auto border-neutral-200 lg:block lg:border-r ${active ? "hidden" : ""}`}>
              <ul className="divide-y divide-neutral-100">
                {conversations.map((conversation) => {
                  const latest = conversation.files.at(-1)!;
                  return <li key={conversation.sender}>
                    <button type="button" aria-pressed={active?.sender === conversation.sender}
                      onClick={() => { setSender(conversation.sender); setSelectedId(undefined); }}
                      className="flex w-full items-center gap-3 border-l-4 border-transparent px-3 py-3 text-left hover:bg-emerald-50 aria-pressed:border-emerald-800 aria-pressed:bg-emerald-50">
                      <SenderAvatar name={conversation.name} sender={conversation.sender} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-black">{conversation.name}</span>
                          <time className="shrink-0 text-xs text-neutral-600" dateTime={new Date(latest.sentAt).toISOString()}>{shortDate.format(latest.sentAt)}</time>
                        </span>
                        <span className="mt-1 block truncate text-xs text-neutral-600">{conversation.files.length} {conversation.files.length === 1 ? "file" : "files"} · {latest.name}</span>
                      </span>
                    </button>
                  </li>;
                })}
              </ul>
              {inbox.hasMore && <button type="button" disabled={inbox.loadingMore} onClick={inbox.loadMore} className="w-full border-t p-3 text-sm font-bold hover:bg-neutral-50 disabled:opacity-60">{inbox.loadingMore ? "Loading…" : "Load older files"}</button>}
            </aside>
            {active ? (
              <section aria-label={`Conversation with ${active.name}`} className="flex min-h-0 min-w-0 flex-col">
                <header className="flex shrink-0 items-center gap-3 border-b border-neutral-200 bg-white px-4 py-3">
                  <button type="button" onClick={() => { setSender(undefined); setSelectedId(undefined); }} aria-label="Back to conversations" className={`${secondary} lg:hidden`}><ArrowLeft size={16} /></button>
                  <SenderAvatar name={active.name} sender={active.sender} />
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-black">{active.name}</h3>
                    {active.name !== active.sender && <p className="truncate text-xs text-neutral-600">{active.sender}</p>}
                  </div>
                </header>
                {selected ? (
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <AttachmentReview key={selected.id} item={selected} shopId={shopId} rates={rates}
                      onCreated={(order) => { setSelectedId(undefined); onCreated(order); }} onBack={() => setSelectedId(undefined)} />
                  </div>
                ) : <ConversationFiles key={active.sender} conversation={active} inbox={inbox} onSelect={setSelectedId} />}
              </section>
            ) : <div className="hidden place-content-center bg-[#f7f4ec] p-8 text-center text-sm text-neutral-700 lg:grid">
              <MessageCircle aria-hidden="true" size={32} className="mx-auto mb-3 text-emerald-800" />
              Choose a conversation to see the files that sender shared.
            </div>}
          </div>
        )}
    </section>
  );
}

function ConversationFiles({ conversation, inbox, onSelect }: {
  conversation: Conversation; inbox: ReturnType<typeof useWhatsAppInbox>; onSelect: (id: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const latestId = conversation.files.at(-1)?.id;

  useEffect(() => {
    const pane = scroller.current;
    if (pane && followLatest.current) pane.scrollTop = pane.scrollHeight;
  }, [latestId]);

  return (
    <div ref={scroller} onScroll={(event) => {
      const pane = event.currentTarget;
      followLatest.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 48;
    }} className="min-h-0 flex-1 overflow-y-auto bg-[#f7f4ec] px-4 py-5 sm:px-7">
      {inbox.hasMore && <button type="button" disabled={inbox.loadingMore} onClick={inbox.loadMore}
        className={`${secondary} mx-auto mb-4 flex bg-white`}>{inbox.loadingMore ? "Loading…" : "Load older files"}</button>}
      <ol className="space-y-3" aria-label="Shared files">
        {conversation.files.map((file, index) => {
          const date = longDate.format(file.sentAt);
          const previous = conversation.files[index - 1];
          const Icon = file.format === "image" ? ImageIcon : FileText;
          return <li key={file.id}>
            {(!previous || longDate.format(previous.sentAt) !== date) &&
              <p className="mx-auto mb-3 w-fit rounded-full bg-white px-3 py-1 text-xs font-semibold text-neutral-600">{date}</p>}
            <div className="max-w-md rounded-xl rounded-tl-sm border border-neutral-200 bg-white p-3 shadow-sm">
              {file.status === "converted" ? (
                <div className="flex items-start gap-3">
                  <span className="rounded-lg bg-emerald-100 p-2 text-emerald-900"><Icon aria-hidden="true" size={18} /></span>
                  <div className="min-w-0">
                    <p className="break-words text-sm font-bold">{file.name}</p>
                    <p className="mt-0.5 text-xs font-semibold text-emerald-800">Order created{file.ticketNumber ? ` · ${file.ticketNumber}` : ""}</p>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => onSelect(file.id)} className="flex w-full items-start gap-3 rounded-lg bg-neutral-100 p-2 text-left hover:bg-emerald-50">
                  <span className="rounded-lg bg-emerald-100 p-2 text-emerald-900"><Icon aria-hidden="true" size={18} /></span>
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-bold">{file.name}</span>
                    <span className="mt-0.5 block text-xs text-neutral-600">{file.status === "ready" ? "Review file" : file.status === "unsupported" ? "Needs a new file" : "Removal pending"}</span>
                  </span>
                </button>
              )}
              {file.caption && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-neutral-800">{file.caption}</p>}
              <time className="mt-2 block text-right text-xs text-neutral-600" dateTime={new Date(file.sentAt).toISOString()}>{fileTime.format(file.sentAt)}</time>
            </div>
          </li>;
        })}
      </ol>
    </div>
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
      <button type="button" onClick={onBack} className={secondary}><ArrowLeft size={16} /> Back to files</button>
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
