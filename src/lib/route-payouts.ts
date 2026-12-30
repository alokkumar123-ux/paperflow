import { FieldValue, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { amountInPaise, printPaymentRef, razorpayConfig, routeEnabled } from "@/lib/print-payments";
import { RequestError } from "@/lib/server-access";

type Config = NonNullable<ReturnType<typeof razorpayConfig>>;
type LinkedAccount = { accountId: string; productId: string; keyId: string; reservedPaise: number };
type ProviderPayment = { id: string; order_id: string; amount: number; currency: string; status: string; fee: number; amount_refunded: number };
type Transfer = { id: string; recipient: string; currency: string; amount: number; status: string; settlement_status?: string | null };
type Payout = {
  shopId: string; ownerUid: string; shopName: string; accountId: string; amount: number; feeReserve: number;
  status: "requested" | "rejected" | "processing" | "transferred" | "settled" | "review";
  transferId?: string; providerStatus?: string; settlementStatus?: string; reason?: string;
};

export const payoutAccounts = adminDb.collection(collections.payoutAccounts);
export const payoutRequests = adminDb.collection(collections.payoutRequests);

function liveConfig() {
  const config = razorpayConfig();
  if (!config?.keyId.startsWith("rzp_live_")) throw new RequestError(503, "Live Razorpay credentials are required.");
  return config;
}

function requireRoute() {
  if (!routeEnabled()) throw new RequestError(503, "Razorpay Route payouts are not enabled yet.");
  return liveConfig();
}

export function transferFeeReserve(amount: number) {
  const bps = Number(process.env.PAPERFLOW_RAZORPAY_ROUTE_FEE_BPS ?? "25");
  if (!Number.isInteger(bps) || bps < 0 || bps > 1000) throw new RequestError(503, "Check the contracted Route transfer fee.");
  return Math.ceil(amount * bps * 118 / 1_000_000);
}

export function withdrawable(net: number, reserved: number) {
  const remaining = Math.max(0, net - reserved);
  const bps = Number(process.env.PAPERFLOW_RAZORPAY_ROUTE_FEE_BPS ?? "25");
  transferFeeReserve(0);
  return Math.floor(remaining * 1_000_000 / (1_000_000 + bps * 118));
}

async function provider<T>(config: Config, path: string, options: { body?: object; idempotency?: string; legacy?: boolean } = {}): Promise<T | null> {
  const headers: Record<string, string> = {
    Authorization: "Basic " + Buffer.from(config.keyId + ":" + config.keySecret).toString("base64"),
  };
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.idempotency) headers["X-Transfer-Idempotency"] = options.idempotency;
  const response = await fetch("https://api.razorpay.com/" + path, {
    method: options.body ? "POST" : "GET", headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    if (options.legacy && (response.status === 404 || (response.status === 400 &&
        /does not exist|not found|invalid.*id/i.test(details?.error?.description ?? "")))) return null;
    throw new RequestError(502, `Razorpay could not complete the request (HTTP ${response.status}). Review your Route account or retry.`);
  }
  return await response.json() as T;
}

async function verifyLinkedAccount(config: Config, accountId: string, productId: string) {
  const account = await provider<{ id: string; type: string; legal_business_name?: string }>(config, "v2/accounts/" + accountId);
  if (account?.id !== accountId || account.type !== "route") throw new RequestError(400, "Choose a Razorpay Route linked account.");
  const product = await provider<{ id: string; product_name: string; activation_status: string; merchant_id?: string }>(
    config, "v2/accounts/" + accountId + "/products/" + productId);
  if (product?.id !== productId || product.product_name !== "route" ||
      (product.merchant_id && product.merchant_id !== accountId) || product.activation_status !== "activated") {
    throw new RequestError(409, "This linked account's Route product must be activated in Razorpay.");
  }
  return account.legal_business_name ?? "";
}

export async function linkPayoutAccount(shopId: string, accountId: unknown, productId: unknown) {
  if (typeof accountId !== "string" || !/^acc_[A-Za-z0-9]+$/.test(accountId) ||
      typeof productId !== "string" || !/^acc_prd_[A-Za-z0-9]+$/.test(productId)) {
    throw new RequestError(400, "Enter the linked account ID and activated Route product ID.");
  }
  const config = liveConfig();
  const name = await verifyLinkedAccount(config, accountId, productId);
  const ref = payoutAccounts.doc(shopId);
  const owner = adminDb.collection(collections.payoutAccountOwners).doc(accountId);
  const shop = adminDb.collection(collections.shops).doc(shopId);
  await adminDb.runTransaction(async (tx) => {
    const [stored, bound, shopSnapshot] = await Promise.all([tx.get(ref), tx.get(owner), tx.get(shop)]);
    if (!shopSnapshot.exists) throw new RequestError(404, "Shop not found.");
    if (bound.exists && bound.get("shopId") !== shopId) throw new RequestError(409, "This account belongs to another PaperFlow shop.");
    if (stored.exists && stored.get("accountId") !== accountId) throw new RequestError(409, "Contact the administrator to reconcile the existing linked account before replacing it.");
    tx.set(ref, { accountId, productId, keyId: config.keyId, name, reservedPaise: stored.get("reservedPaise") ?? 0 }, { merge: true });
    tx.set(owner, { shopId });
  });
}

function linkedAccount(snapshot: DocumentSnapshot, config: Config): LinkedAccount {
  const account = snapshot.data() as LinkedAccount | undefined;
  if (!account || account.keyId !== config.keyId) throw new RequestError(409, "An administrator must verify and link the shop's Razorpay Route account.");
  return account;
}

export async function reconciledEarnings(shopId: string, config: Config) {
  const orders = await adminDb.collection(collections.orders).where("shopId", "==", shopId).get();
  const paid = orders.docs.filter((order) => order.get("paymentStatus") === "paid_online" && order.get("paymentMode") === "online");
  let net = 0;
  const seen = new Set<string>();
  // Reconcile current provider fees and refunds, including live payments recorded before payouts were introduced.
  for (let offset = 0; offset < paid.length; offset += 8) {
    const batch = paid.slice(offset, offset + 8);
    const records = await adminDb.getAll(...batch.map((order) => printPaymentRef(order.id)));
    const amounts = await Promise.all(records.map(async (record, index) => {
      const paymentId = record.get("paymentId");
      const mode = record.get("providerMode");
      if (mode === "test" || !/^pay_[A-Za-z0-9]+$/.test(paymentId ?? "")) return 0;
      if (seen.has(paymentId)) return 0;
      seen.add(paymentId);
      const payment = await provider<ProviderPayment>(config, "v1/payments/" + paymentId, { legacy: !mode });
      if (!payment) return 0;
      if (payment.id !== paymentId || payment.order_id !== record.get("providerOrderId") ||
          payment.amount !== amountInPaise(batch[index].get("amount")) || payment.amount !== record.get("amount") ||
          payment.currency !== "INR") throw new RequestError(409, "A payment requires reconciliation.");
      if (payment.status !== "captured" && payment.status !== "refunded") return 0;
      if (!Number.isSafeInteger(payment.fee) || payment.fee < 0 ||
          !Number.isSafeInteger(payment.amount_refunded) || payment.amount_refunded < 0 || payment.amount_refunded > payment.amount) {
        throw new RequestError(409, "Razorpay payment fees or refunds are not yet available.");
      }
      return payment.amount - payment.fee - payment.amount_refunded;
    }));
    net += amounts.reduce((sum, amount) => sum + amount, 0);
  }
  return net;
}

export function payoutView(snapshot: DocumentSnapshot) {
  const request = snapshot.data() as Payout & { createdAt?: { toMillis(): number } };
  return { id: snapshot.id, shopId: request.shopId, shopName: request.shopName, accountId: request.accountId,
    amount: request.amount, feeReserve: request.feeReserve, status: request.status, reason: request.reason,
    transferId: request.transferId, providerStatus: request.providerStatus, settlementStatus: request.settlementStatus,
    createdAt: request.createdAt?.toMillis() ?? 0 };
}

export async function payoutOverview(shopId: string) {
  const [account, requests] = await Promise.all([payoutAccounts.doc(shopId).get(), payoutRequests.where("shopId", "==", shopId).get()]);
  const config = razorpayConfig();
  const ready = routeEnabled() && account.exists && account.get("keyId") === config?.keyId;
  const earnings = ready && config ? await reconciledEarnings(shopId, config) : null;
  const history = requests.docs.map(payoutView);
  if (ready && config) {
    // A shop can check the current transfer and settlement status by refreshing the dashboard.
    const unsettled = history.filter((item) => item.transferId && ["processing", "transferred", "review"].includes(item.status));
    for (let offset = 0; offset < unsettled.length; offset += 8) {
      const results = await Promise.allSettled(unsettled.slice(offset, offset + 8).map(async (item) => {
        const transfer = checkedTransfer(await provider<Transfer>(config, "v1/transfers/" + item.transferId), item);
        return recordTransfer(item.id, transfer);
      }));
      for (const result of results) {
        if (result.status === "fulfilled") history[history.findIndex((item) => item.id === result.value.id)] = result.value;
      }
    }
  }
  return {
    linked: account.exists, enabled: ready, accountId: account.get("accountId") ?? null,
    available: earnings === null ? null : withdrawable(earnings, account.get("reservedPaise") ?? 0),
    requests: history.sort((a, b) => b.createdAt - a.createdAt),
  };
}

export async function requestPayout(shopId: string, ownerUid: string, shopName: string, id: string, amount: unknown) {
  const config = requireRoute();
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 100) throw new RequestError(400, "Enter a payout of at least ₹1.");
  const previewAccount = payoutAccounts.doc(shopId);
  const ref = payoutRequests.doc(id);
  const existing = await ref.get();
  if (existing.exists) {
    if (existing.get("shopId") === shopId && existing.get("ownerUid") === ownerUid && existing.get("amount") === amount) return payoutView(existing);
    throw new RequestError(409, "This request ID has already been used.");
  }
  linkedAccount(await previewAccount.get(), config);
  const net = await reconciledEarnings(shopId, config);
  const feeReserve = transferFeeReserve(amount);
  await adminDb.runTransaction(async (tx) => {
    const [accountSnapshot, request] = await Promise.all([tx.get(previewAccount), tx.get(ref)]);
    if (request.exists) {
      if (request.get("shopId") !== shopId || request.get("ownerUid") !== ownerUid || request.get("amount") !== amount) throw new RequestError(409, "This request ID has already been used.");
      return;
    }
    const account = linkedAccount(accountSnapshot, config);
    if (amount + feeReserve > net - account.reservedPaise) throw new RequestError(409, "The requested amount exceeds the available balance.");
    tx.update(previewAccount, { reservedPaise: FieldValue.increment(amount + feeReserve) });
    tx.create(ref, { shopId, ownerUid, shopName, accountId: account.accountId, amount, feeReserve,
      status: "requested", createdAt: FieldValue.serverTimestamp() });
  });
  return payoutView(await ref.get());
}

function checkedTransfer(transfer: Transfer | null, request: Pick<Payout, "accountId" | "amount">) {
  if (!transfer || !/^trf_[A-Za-z0-9]+$/.test(transfer.id) || transfer.recipient !== request.accountId ||
      transfer.amount !== request.amount || transfer.currency !== "INR") throw new RequestError(502, "The transfer response requires review.");
  return transfer;
}

async function recordTransfer(id: string, transfer: Transfer) {
  const ref = payoutRequests.doc(id);
  const status = ["failed", "reversed", "partially_reversed"].includes(transfer.status) ? "review"
    : transfer.status === "processed" && transfer.settlement_status === "settled" ? "settled"
    : transfer.status === "processed" ? "transferred" : "processing";
  await adminDb.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.get("transferId") && current.get("transferId") !== transfer.id) throw new RequestError(409, "Transfer ID mismatch.");
    if ((current.get("status") === "settled" && ["processing", "transferred"].includes(status)) ||
        (current.get("status") === "transferred" && status === "processing")) return;
    tx.update(ref, { transferId: transfer.id, status, providerStatus: transfer.status,
      settlementStatus: transfer.settlement_status ?? "", updatedAt: FieldValue.serverTimestamp() });
  });
  return payoutView(await ref.get());
}

export async function decidePayout(id: string, adminUid: string, action: unknown, reason: unknown) {
  const ref = payoutRequests.doc(id);
  const original = await ref.get();
  if (!original.exists) throw new RequestError(404, "Payout request not found.");
  const request = original.data() as Payout;
  const accountRef = payoutAccounts.doc(request.shopId);
  if (action === "reject") {
    const note = typeof reason === "string" ? reason.trim().slice(0, 400) : "";
    if (!note) throw new RequestError(400, "Enter a reason for rejecting the payout.");
    await adminDb.runTransaction(async (tx) => {
      const [current, account] = await Promise.all([tx.get(ref), tx.get(accountRef)]);
      if (current.get("status") === "rejected") return;
      if (current.get("status") !== "requested" || !account.exists) throw new RequestError(409, "Only an unapproved request can be rejected.");
      tx.update(accountRef, { reservedPaise: FieldValue.increment(-request.amount - request.feeReserve) });
      tx.update(ref, { status: "rejected", reason: note, decidedBy: adminUid, decidedAt: FieldValue.serverTimestamp() });
    });
    return payoutView(await ref.get());
  }
  if (action !== "approve" && action !== "refresh") throw new RequestError(400, "Unknown payout action.");
  const config = requireRoute();
  if (request.transferId) {
    const transfer = checkedTransfer(await provider<Transfer>(config, "v1/transfers/" + request.transferId), request);
    return recordTransfer(id, transfer);
  }
  if (action !== "approve" || !["requested", "processing"].includes(request.status)) throw new RequestError(409, "This payout cannot be approved.");
  const account = linkedAccount(await accountRef.get(), config);
  if (account.accountId !== request.accountId) throw new RequestError(409, "The linked account needs reconciliation.");
  // Validate the account and current net earnings before the first irreversible transfer attempt.
  if (request.status === "requested") {
    await verifyLinkedAccount(config, account.accountId, account.productId);
    const net = await reconciledEarnings(request.shopId, config);
    await adminDb.runTransaction(async (tx) => {
      const [current, stored] = await Promise.all([tx.get(ref), tx.get(accountRef)]);
      if (current.get("status") === "processing") return;
      if (current.get("status") !== "requested") throw new RequestError(409, "The payout has already been decided.");
      const account = linkedAccount(stored, config);
      if (account.accountId !== request.accountId || account.reservedPaise > net) throw new RequestError(409, "The balance or linked account needs reconciliation before approval.");
      tx.update(ref, { status: "processing", decidedBy: adminUid, decidedAt: FieldValue.serverTimestamp() });
    });
  }
  // Persist the approved state first. Retrying uses the same provider idempotency key and body.
  const transfer = checkedTransfer(await provider<Transfer>(config, "v1/transfers", {
    idempotency: id, body: { account: request.accountId, amount: request.amount, currency: "INR", notes: { paperflow_payout: id } },
  }), request);
  return recordTransfer(id, transfer);
}
