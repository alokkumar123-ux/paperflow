export const collections = {
  shops: "paperflow_shops",
  orders: "paperflow_orders",
  counters: "paperflow_counters",
  admins: "paperflow_admins",
  printAttempts: "paperflow_print_attempts",
} as const;

export const uploadRoot = "paperflow_uploads";
export const maxFileBytes = 20 * 1024 * 1024;
export const maxFiles = 10;
