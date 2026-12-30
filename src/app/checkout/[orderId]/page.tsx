"use client";

export const dynamic = "force-dynamic";

import { use, useCallback } from "react";
import { useRouter } from "next/navigation";
import PrintUpiCheckout from "@/components/PrintUpiCheckout";

export default function OrderCheckoutPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = use(params);
  const router = useRouter();
  const openTicket = useCallback(() => {
    router.replace(`/ticket/${encodeURIComponent(orderId)}`);
  }, [orderId, router]);

  return (
    <main className="min-h-screen paper-grid bg-[var(--background)] px-4 py-10">
      <section className="mx-auto max-w-xl overflow-hidden rounded-xl border-2 border-[#191919] bg-white shadow-[5px_5px_0px_#191919]">
        <header className="border-b-2 border-[#191919] bg-[#e75325] px-5 py-4 text-white">
          <h1 className="text-xl font-black">Pay for your print order</h1>
          <p className="mt-1 text-sm">Your print ticket will appear once payment is confirmed.</p>
        </header>
        <PrintUpiCheckout key={orderId} orderId={orderId} onPaid={openTicket} />
      </section>
    </main>
  );
}
