import { GridSkeleton } from "@/components/skeletons";

export default function Loading() {
  return (
    <div className="space-y-6">
      <div className="skeleton h-10 w-48 rounded-[12px]" />
      <GridSkeleton count={6} />
    </div>
  );
}
