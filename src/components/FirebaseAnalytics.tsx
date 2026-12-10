"use client";

import { useEffect } from "react";
import { initializeAnalytics } from "@/lib/firebase";

export default function FirebaseAnalytics() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FIREBASE_ANALYTICS_ENABLED === "true") {
      void initializeAnalytics().catch(() => {});
    }
  }, []);
  return null;
}
