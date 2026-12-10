import { adminAuth, adminDb, adminStorage } from "../src/lib/firebase-admin";
import { collections } from "../src/lib/collections";

const flags = process.argv.slice(2);
const apply = flags.includes("--apply");
const shopId = flags.find((arg) => !arg.startsWith("--"));
if (!shopId || !/^[a-zA-Z0-9_-]+$/.test(shopId)) {
  throw new Error("Usage: bun scripts/migrate-legacy.ts SHOP_ID [--apply]");
}

const shop = (await adminDb.collection("shops").doc(shopId).get()).data();
if (!shop || typeof (shop.ownerEmail || shop.owner_email) !== "string") throw new Error("Legacy PaperFlow shop is missing.");
const owner = await adminAuth.getUserByEmail(String(shop.ownerEmail || shop.owner_email).toLowerCase());
if (owner.disabled) throw new Error("The legacy owner account is disabled.");

const legacyOrders = await adminDb.collection("orders").where("shopId", "==", shopId).get();
console.log(`${apply ? "Migrating" : "Dry run"}: one shop and ${legacyOrders.size} order records.`);
if (!apply) process.exit(0);

const migratedShop = adminDb.collection(collections.shops).doc(shopId);
const counterId = `shop_${shopId}`;
const oldCounter = (await adminDb.collection("counters").doc(counterId).get()).get("current");
const lastTicket = Math.max(1000, Number(oldCounter) || 0, ...legacyOrders.docs.map((doc) => Number(doc.get("ticketNum")) || 0));
await adminDb.runTransaction(async (tx) => {
  const nextCounter = adminDb.collection(collections.counters).doc(counterId);
  const [existingShop, existingCounter] = await Promise.all([tx.get(migratedShop), tx.get(nextCounter)]);
  if (!existingShop.exists) tx.create(migratedShop, {
    id: shopId, name: shop.name || "Print Shop", ownerUid: owner.uid, ownerEmail: owner.email,
    rateBw: shop.rateBw ?? shop.rate_bw ?? 2, rateColor: shop.rateColor ?? shop.rate_color ?? 10,
    duplexDiscount: shop.duplexDiscount ?? shop.duplex_discount ?? 0.15,
    isOpen: shop.isOpen ?? shop.is_open ?? true, isBlocked: !!(shop.isBlocked || shop.is_blocked),
    ...(shop.createdAt ? { createdAt: shop.createdAt } : {}),
  });
  if ((existingCounter.get("current") || 0) < lastTicket) tx.set(nextCounter, { current: lastTicket });
});

const bucket = adminStorage.bucket();
let missingFiles = 0;
let unavailableTickets = 0;
for (const order of legacyOrders.docs) {
  const target = adminDb.collection(collections.orders).doc(order.id);
  if ((await target.get()).exists) continue;
  const data = order.data();
  const sourceFiles = Array.isArray(data.files) && data.files.length ? data.files :
    [{ name: data.fileName || "Document", path: data.filePath }];
  const files = await Promise.all(sourceFiles.map(async (file, index) => {
    const name = typeof file.name === "string" ? file.name : "Document";
    const output: Record<string, unknown> = { name };
    for (const field of ["size", "pageCount", "pageRange", "totalPages"]) {
      if (typeof file[field] === "string" || typeof file[field] === "number") output[field] = file[field];
    }
    const sourcePath = file.path || (index === 0 ? data.filePath : null);
    if (typeof sourcePath === "string" && sourcePath.startsWith(`orders/${shopId}/`) &&
        sourcePath.split("/").every((part: string) => !!part && part !== "." && part !== ".." && !part.includes("\\")) &&
        data.status !== "completed") {
      const source = bucket.file(sourcePath);
      if ((await source.exists())[0]) {
        const [meta] = await source.getMetadata();
        const destinationPath = `paperflow_uploads/${shopId}/migration/${order.id}/${index}_${name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-150)}`;
        const destination = bucket.file(destinationPath);
        if (!(await destination.exists())[0]) {
          const [bytes] = await source.download();
          await destination.save(bytes, { resumable: false, preconditionOpts: { ifGenerationMatch: 0 },
            metadata: { contentType: meta.contentType, cacheControl: "private, no-store" } });
        }
        output.path = destinationPath;
      } else {
        missingFiles++;
      }
    }
    return output;
  }));
  const snapshot: Record<string, unknown> = { id: order.id, shopId, files };
  for (const field of ["ticketNumber", "ticketNum", "fileName", "fileSize", "pageCount",
    "copies", "color", "sides", "amount", "subtotal", "discountTotal", "paymentStatus",
    "status", "notes", "createdAt", "updatedAt", "completedAt"]) {
    if (data[field] !== undefined) snapshot[field] = data[field];
  }
  if (typeof data.customerUid === "string" && data.customerUid !== "anonymous" && data.customerUid) {
    snapshot.customerUid = data.customerUid;
  } else unavailableTickets++;
  await target.create(snapshot);
}
console.log(`Migration completed. ${missingFiles} referenced files were already missing. ${unavailableTickets} migrated tickets have no customer account mapping.`);
