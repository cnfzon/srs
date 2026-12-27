"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { onAuthStateChanged } from "firebase/auth";
import type { User } from "firebase/auth";
import { doc, onSnapshot } from "firebase/firestore";
import { onValue, ref } from "firebase/database";
import { auth, db, rtdb } from "@/lib/firebase";

type Session = {
  user: User;
  /** 據點人員：可管理據點與核銷。這裡只決定畫面，真正的限制在安全規則與 API */
  isStaff: boolean;
  /** 機器人操作員：資料庫白名單 operators/{uid} */
  isOperator: boolean;
};

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession 只能在登入後的頁面使用");
  return session;
}

type Props = { children: ReactNode; loading: ReactNode; onSignedOut: () => void };

export function SessionProvider({ children, loading, onSignedOut }: Props) {
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [isOperator, setIsOperator] = useState<boolean | null>(null);

  useEffect(
    () =>
      onAuthStateChanged(auth, (next) => {
        setUser(next);
        setRole(null);
        setIsOperator(null);
        if (!next) onSignedOut();
      }),
    [onSignedOut]
  );

  useEffect(() => {
    if (!user) return;
    const stopRole = onSnapshot(
      doc(db, "users", user.uid),
      (snapshot) => setRole(snapshot.get("role") ?? "user"),
      () => setRole("user")
    );
    const stopOperator = onValue(
      ref(rtdb, `operators/${user.uid}`),
      (snapshot) => setIsOperator(snapshot.val() === true),
      () => setIsOperator(false)
    );
    return () => {
      stopRole();
      stopOperator();
    };
  }, [user]);

  if (!user || role === null) return <>{loading}</>;
  const session = { user, isStaff: role === "staff" || role === "admin", isOperator: isOperator === true };
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
