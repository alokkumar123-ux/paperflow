import { apiError, documentId, requireAdmin, RequestError } from "@/lib/server-access";
import { decidePayout, linkPayoutAccount, payoutAccounts, payoutRequests, payoutView, saveManualBank } from "@/lib/route-payouts";
import { routeEnabled, manualPayoutsEnabled } from "@/lib/print-payments";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin(request);
    const body = await request.json();
    if (body.action === "list") {
      const [accounts, requests] = await Promise.all([payoutAccounts.get(), payoutRequests.get()]);
      return Response.json({
        enabled: routeEnabled() || manualPayoutsEnabled(), route: routeEnabled(), manual: manualPayoutsEnabled(),
        accounts: accounts.docs.map((account) => ({ shopId: account.id, accountId: account.get("accountId"), productId: account.get("productId"), name: account.get("name"), bank: account.get("manualBank") })),
        requests: requests.docs.map((doc) => payoutView(doc, true)).sort((a, b) => b.createdAt - a.createdAt),
      });
    }
    if (body.action === "bank") {
      await saveManualBank(documentId(body.shopId), admin.uid, body);
      return Response.json({ success: true });
    }
    if (body.action === "link") {
      await linkPayoutAccount(documentId(body.shopId), body.accountId, body.productId);
      return Response.json({ success: true });
    }
    if (!["approve", "reject", "refresh", "complete"].includes(body.action)) throw new RequestError(400, "Unknown payout action.");
    return Response.json(await decidePayout(documentId(body.id), admin.uid, body.action, body.reason, body.confirmed));
  } catch (error) {
    return apiError(error);
  }
}
