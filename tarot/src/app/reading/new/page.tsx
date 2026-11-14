import { NewReadingForm } from "./new-reading-form";

export default async function NewReadingPage({
  searchParams,
}: {
  searchParams: Promise<{ scene?: string }>;
}) {
  const sp = await searchParams;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">新占卜</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          写下你的问题，再选择在网页抽牌，或录入手边已经抽到的牌。
        </p>
      </div>
      <NewReadingForm initialSceneId={sp.scene} />
    </div>
  );
}
