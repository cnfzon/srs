"use client";

import { useCallback } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/layout/Sidebar";
import { SessionProvider } from "@/hooks/useSession";
import { USE_EMULATORS } from "@/lib/demo";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const onSignedOut = useCallback(() => router.replace("/"), [router]);

  return (
    <SessionProvider onSignedOut={onSignedOut} loading={<Loading />}>
      <div className="h-screen bg-[#0f172a] text-slate-50 flex">
        <Sidebar />
        <main className="flex-1 relative overflow-y-auto">
          <div className="absolute top-0 left-0 w-full h-64 bg-gradient-to-b from-blue-600/5 to-transparent pointer-events-none" />
          {USE_EMULATORS && (
            <p className="relative z-20 bg-amber-400 px-8 py-1.5 text-center text-xs font-black text-slate-900">
              示範模式：所有資料都是假資料
            </p>
          )}
          <div className="relative z-10 p-8 max-w-7xl mx-auto">{children}</div>
        </main>
      </div>
    </SessionProvider>
  );
}

function Loading() {
  return (
    <div className="min-h-screen bg-[#0f172a] text-slate-50 flex items-center justify-center">
      <div className="text-center space-y-4">
        <div className="w-12 h-12 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
        <p className="text-slate-400 font-medium text-xs">正在驗證身份...</p>
      </div>
    </div>
  );
}
