"use client";

import type { PropsWithChildren } from "react";

import { LoginRefreshTrigger } from "@/analysis/LoginRefreshTrigger";
import type { AppLocale } from "@/i18n/locale";
import { I18nProvider } from "@/providers/i18n-provider";
import { QueryProvider } from "@/providers/query-provider";
import { TamaguiProvider } from "@/providers/tamagui-provider";
import { CabWalletProvider } from "@/wallet/CabWalletProvider";

type AppProvidersProps = PropsWithChildren<{
  initialLocale: AppLocale;
}>;

export function AppProviders({ children, initialLocale }: AppProvidersProps) {
  return (
    <I18nProvider initialLocale={initialLocale}>
      <QueryProvider>
        <CabWalletProvider>
          <TamaguiProvider>
            <LoginRefreshTrigger />
            {children}
          </TamaguiProvider>
        </CabWalletProvider>
      </QueryProvider>
    </I18nProvider>
  );
}
