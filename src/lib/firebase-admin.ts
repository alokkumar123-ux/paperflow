import { getApp, getApps, initializeApp, cert, applicationDefault } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "bola-f035f";
const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "bola-f035f.firebasestorage.app";
const localKey = resolve("service-account.json");

function initializeAdmin() {
  const credentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    (process.env.NODE_ENV !== "production" && existsSync(localKey) ? readFileSync(localKey, "utf8") : "");
  if (!credentials) return initializeApp({ projectId, storageBucket, credential: applicationDefault() });

  const key = JSON.parse(credentials);
  if (key.project_id !== projectId) throw new Error("Firebase Admin credentials are for a different project.");
  return initializeApp({
    projectId, storageBucket,
    credential: cert({
      projectId: key.project_id,
      clientEmail: key.client_email,
      privateKey: key.private_key.replace(/\\n/g, "\n"),
    }),
  });
}

const app = getApps().length ? getApp() : initializeAdmin();
export const adminDb = getFirestore(app);
export const adminAuth = getAuth(app);
export const adminStorage = getStorage(app);
