import type { ReactNode } from "react";
import { ChartGrid } from "@/components/ChartGrid";
import { SectionTitle } from "@/components/SectionTitle";

interface ChartGroupProps {
  title: string;
  loading?: boolean;
  skeletonCount?: number;
  children: ReactNode;
}

/** Section heading paired with a responsive chart grid and shared loading state. */
export function ChartGroup({ title, loading = false, skeletonCount = 4, children }: ChartGroupProps) {
  return (
    <>
      <SectionTitle>{title}</SectionTitle>
      <ChartGrid loading={loading} skeletonCount={skeletonCount}>
        {children}
      </ChartGrid>
    </>
  );
}
