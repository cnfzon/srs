// 領取之後的流程：已領取 → 已歸還 → 清洗中 → 可再使用。前端、API 與測試共用。

export type LoanStatus = "REDEEMED" | "RETURNED" | "WASHING" | "AVAILABLE";

export const LOAN_LABEL: Record<LoanStatus, string> = {
  REDEEMED: "已領取",
  RETURNED: "已歸還",
  WASHING: "清洗中",
  AVAILABLE: "可再使用",
};

/** 每個狀態只能從前一個狀態進入，不能跳過或倒退 */
export const PREVIOUS_STATUS: Record<Exclude<LoanStatus, "REDEEMED">, LoanStatus> = {
  RETURNED: "REDEEMED",
  WASHING: "RETURNED",
  AVAILABLE: "WASHING",
};
