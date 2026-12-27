import { auth } from "@/lib/firebase";

/** 呼叫需要登入的 API。失敗時丟出可以直接顯示給使用者的訊息 */
export async function callApi<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("請先登入");
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? "系統異常，請稍後再試");
  return data as T;
}

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "系統異常，請稍後再試");
