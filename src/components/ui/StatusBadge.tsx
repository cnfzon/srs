import { STATUS_LABEL } from "@/lib/stock";
import type { StockStatus } from "@/lib/stock";

const CLASSES: Record<StockStatus, string> = {
  STABLE: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  WARNING: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  CRITICAL: "bg-red-500/10 text-red-400 border-red-500/30",
};

export function StatusBadge({ status }: { status: StockStatus }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${CLASSES[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}
