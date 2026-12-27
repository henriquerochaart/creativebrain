"use client";

import { usePathname } from "next/navigation";
import { AreaSkeleton } from "@/components/skeletons";

const TODO = ["places", "ai"];

export default function Loading() {
  const area = usePathname().split("/")[2] ?? null;
  return <AreaSkeleton area={area} todo={TODO.includes(area ?? "")} />;
}
