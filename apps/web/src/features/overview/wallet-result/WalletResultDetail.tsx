"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";

import {
  CabCard,
  CabErrorPanel,
  CabKeyValueList,
  CabLineChart,
  CabLoadingPanel,
  CabRangeSelector,
  CabStack,
  CabText,
} from "@/design-system";
import { SUPPORTED_CHAIN_ID } from "@/chains/chains";
import type { OverviewRange } from "@/features/overview/overview.types";
import { useCabWallet } from "@/wallet/useCabWallet";

import { mapWalletResultDetail, type WalletResultDetailViewModel } from "./walletResult.mappers";
import { useSetReferenceAssetMutation, useWalletResultQuery } from "./walletResult.queries";
import styles from "./WalletResultDetail.module.css";

const OVERVIEW_RANGES: readonly OverviewRange[] = ["30d", "90d", "full_history"];

const toRange = (value: string | null): OverviewRange =>
  (OVERVIEW_RANGES as readonly string[]).includes(value ?? "") ? (value as OverviewRange) : "30d";

function Reasons({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((line) => <CabText key={line} variant="caption" color="$secondary">{line}</CabText>)}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <CabCard density="default">
      <CabStack gap="$3">
        <CabText variant="label">{title}</CabText>
        {children}
      </CabStack>
    </CabCard>
  );
}

/** Detail screen of the wallet result in underlying assets (spec 022 FR-009). */
export function WalletResultDetail() {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const range = toRange(searchParams.get("range"));
  const { address, chainId } = useCabWallet();
  const walletAddress = address?.toLowerCase() ?? "";
  const resolvedChainId = chainId ?? SUPPORTED_CHAIN_ID;
  const query = useWalletResultQuery({ walletAddress, chainId: resolvedChainId, range });
  const mutation = useSetReferenceAssetMutation();
  const key = (path: string) => `overview:walletResult.${path}`;

  if (query.isError && !query.data) return <CabErrorPanel title={t(key("loadError"))} />;
  if (!query.data) return <CabLoadingPanel label={t(key("loading"))} />;
  const viewModel: WalletResultDetailViewModel = mapWalletResultDetail({
    response: query.data, locale: i18n.language, translate: (path, options) => t(path, options ?? {}),
  });

  return (
    <CabStack gap="$4">
      <CabStack gap="$2">
        <Link href="/overview"><CabText variant="caption">{t(key("back"))}</CabText></Link>
        <CabText variant="heading">{t(key("title"))}</CabText>
        <CabRangeSelector
          options={OVERVIEW_RANGES.map((option) => ({ key: option, label: t(`overview:ranges.${option}`) }))}
          selectedKey={range}
          onSelect={(next) => router.replace(`${pathname}?range=${next}`)}
        />
      </CabStack>

      <Section title={t(key("sections.reference"))}>
        <CabRangeSelector
          options={viewModel.referenceOptions}
          selectedKey={viewModel.selectedReference}
          disabled={mutation.isPending || !walletAddress}
          onSelect={(assetKey) => mutation.mutate({ walletAddress, chainId: resolvedChainId, assetKey })}
        />
        <Reasons lines={[...viewModel.referenceNotes, ...viewModel.referenceReasons]} />
      </Section>

      <Section title={t(key("sections.quantities"))}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t(key("columns.asset"))}</th>
              <th scope="col">{t(key("columns.quantity"))}</th>
              <th scope="col">{t(key("columns.valueUsd"))}</th>
              <th scope="col">{t(key("columns.startQuantity"))}</th>
              <th scope="col">{t(key("columns.endQuantity"))}</th>
              <th scope="col">{t(key("columns.change"))}</th>
            </tr>
          </thead>
          <tbody>
            {viewModel.quantities.rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.label}{row.note ? <CabText variant="caption" color="$secondary">{row.note}</CabText> : null}</th>
                <td>{row.quantity}</td>
                <td>{row.valueUsd}</td>
                <td>{row.start}</td>
                <td>{row.end}</td>
                <td>{row.change}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {viewModel.quantities.rows.filter((row) => row.series.length > 1).map((row) => (
          <CabStack key={row.key} gap="$2">
            <CabText variant="caption">{row.label}</CabText>
            <CabLineChart
              data={row.series}
              xKey="day"
              series={[{ key: "quantity", label: row.label }]}
              ariaLabel={`${t(key("sections.quantities"))}: ${row.label}`}
            />
            <Reasons lines={row.reasons} />
          </CabStack>
        ))}
        <Reasons lines={[
          ...(viewModel.quantities.asOf ? [viewModel.quantities.asOf] : []),
          ...(viewModel.quantities.historyAsOf ? [viewModel.quantities.historyAsOf] : []),
          ...viewModel.quantities.reasons,
        ]} />
      </Section>

      <Section title={t(key("sections.series"))}>
        <CabLineChart
          data={viewModel.series.points}
          xKey="day"
          series={[{ key: "units", label: t(key("labels.walletValue")) }]}
          ariaLabel={t(key("sections.series"))}
        />
        <Reasons lines={viewModel.series.reasons} />
      </Section>

      <Section title={t(key("sections.monthly"))}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t(key("columns.month"))}</th>
              <th scope="col">{t(key("columns.rewardsUsd"))}</th>
              <th scope="col">{t(key("columns.rewardsUnits"))}</th>
              <th scope="col">{t(key("columns.withdrawalsUsd"))}</th>
              <th scope="col">{t(key("columns.withdrawalsUnits"))}</th>
              <th scope="col">{t(key("columns.mark"))}</th>
            </tr>
          </thead>
          <tbody>
            {viewModel.monthly.rows.map((row) => (
              <tr key={row.month}>
                <th scope="row">{row.month}</th>
                <td>{row.rewardsUsd}</td>
                <td>{row.rewardsUnits}</td>
                <td>{row.withdrawalsUsd}</td>
                <td>{row.withdrawalsUnits}</td>
                <td>{[row.mark, ...row.notes, ...row.reasons].filter(Boolean).join(" · ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title={t(key("sections.breakdown"))}>
        <CabKeyValueList items={viewModel.breakdown.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        <Reasons lines={viewModel.breakdown.reasons} />
      </Section>

      <Section title={t(key("sections.shadow"))}>
        <CabKeyValueList items={viewModel.shadow.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        <Reasons lines={viewModel.shadow.reasons} />
      </Section>
    </CabStack>
  );
}
