import { adminAuth, adminDb } from "../src/lib/firebase-admin";
import { collections } from "../src/lib/collections";

const uid = process.argv[2];
if (!uid) throw new Error("Usage: bun scripts/set-admin.ts FIREBASE_AUTH_UID");
const user = await adminAuth.getUser(uid);
if (user.disabled || !user.email || !user.providerData.some((provider) => provider.providerId === "password")) {
  throw new Error("The administrator needs an enabled Firebase email/password account.");
}
await adminDb.collection(collections.admins).doc(uid).set({ role: "super_admin" });
console.log("PaperFlow administrator role granted.");
