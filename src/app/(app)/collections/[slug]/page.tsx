import { notFound } from "next/navigation";
import { Suspense } from "react";
import { collectionReferences, getCollection, toPublic } from "@/server/references";
import { ReferenceGrid } from "@/components/reference-grid";
import { CaptureBox } from "@/components/capture-box";
import { CollectionTitle } from "@/components/collection-actions";
import { dict } from "@/server/lang";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { d } = await dict();
  const col = await getCollection((await params).slug);
  return { title: col?.name ?? d.nav.collections };
}

export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { lang, d } = await dict();
  const { slug } = await params;
  const col = await getCollection(slug);
  if (!col) notFound();
  const refs = await collectionReferences(col.id);
  return (
    <div className="space-y-8">
      <header>
        <CollectionTitle id={col.id} name={col.name} emoji={col.emoji} auto={col.auto} />
        {col.description && <p className="mt-1 text-sm text-ink-2">{col.description}</p>}
      </header>
      <Suspense>
        <CaptureBox collectionId={col.id} compact />
      </Suspense>
      <ReferenceGrid references={refs.map(toPublic)} lang={lang} showStatus empty={d.collections.emptyOne} />
    </div>
  );
}
