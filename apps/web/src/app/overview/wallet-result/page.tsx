"use client";

import { Suspense, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";

import { WalletResultDetail } from "@/features/overview/wallet-result/WalletResultDetail";
import { useCabWallet } from "@/wallet/useCabWallet";

/** Wallet result in underlying assets, detail screen (spec 022 FR-009). */
export default function WalletResultPage() {
  const router = useRouter();
  const { t } = useTranslation(["navigation"]);
  const { status, isAuthenticated, isAuthReady } = useCabWallet();

  useEffect(() => {
    if (isAuthReady && (status === "disconnected" || !isAuthenticated)) router.replace("/");
  }, [isAuthenticated, isAuthReady, router, status]);

  if (!isAuthReady || status === "disconnected" || !isAuthenticated) return null;

  return (
    <>
      <a href="#wallet-result-content" className="cab-skip-link">
        {t("navigation:a11y.skipToContent", { defaultValue: "Skip to main content" })}
      </a>
      <div id="wallet-result-content" tabIndex={-1}>
        <Suspense fallback={null}>
          <WalletResultDetail />
        </Suspense>
      </div>
    </>
  );
}
