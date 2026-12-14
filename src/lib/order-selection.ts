import { formatSelectedPagesToRange, getSelectedPageNumbers } from "@/lib/utils";

export function selectedPrintPages(value: unknown, totalPages: number) {
  const range = typeof value === "string" ? value.trim() : "";
  if (range && range !== "all" && (range.length > 2000 ||
      !/^\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*$/.test(range) ||
      (range.match(/\d+/g) || []).some((page) => Number(page) < 1 || Number(page) > totalPages))) {
    return null;
  }
  const pages = getSelectedPageNumbers(range.replace(/\s/g, ""), totalPages);
  return { pageCount: pages.length, pageRange: formatSelectedPagesToRange(pages) };
}
