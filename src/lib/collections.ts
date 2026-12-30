export const collections = {
  shops: "paperflow_shops",
  orders: "paperflow_orders",
  counters: "paperflow_counters",
  admins: "paperflow_admins",
  printAttempts: "paperflow_print_attempts",
  printPayments: "paperflow_print_payments",
  payoutAccounts: "paperflow_payout_accounts",
  payoutAccountOwners: "paperflow_payout_account_owners",
  payoutRequests: "paperflow_payout_requests",
  whatsappInbox: "paperflow_whatsapp_inbox",
  whatsappAttachments: "paperflow_whatsapp_attachments",
  whatsappConnections: "paperflow_whatsapp_connections",
  whatsappNumbers: "paperflow_whatsapp_numbers",
} as const;

export const uploadRoot = "paperflow_uploads";
export const maxFileBytes = 20 * 1024 * 1024;
export const maxFiles = 10;
