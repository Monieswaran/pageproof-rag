export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6">
      <p className="text-sm font-semibold uppercase tracking-wide text-indigo-600">
        ViralLens
      </p>
      <h1 className="text-4xl font-bold tracking-tight">
        Chat With Your Documents
      </h1>
      <p className="text-lg text-slate-600">
        Upload your documents and ask questions. Answers come from your content,
        with sources.
      </p>
      <p className="text-sm text-slate-500">
        Coming soon: sign-in, document upload and chat.
      </p>
    </main>
  );
}
