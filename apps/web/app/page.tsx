export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-5 py-16 sm:px-8">
      <section className="relative overflow-hidden rounded-[2rem] border-2 border-forest bg-white p-8 shadow-[6px_6px_0_0_var(--color-forest)] sm:p-12">
        {/* Organic accent shape */}
        <div
          aria-hidden="true"
          className="absolute -top-16 -right-16 size-48 rounded-[60%_40%_55%_45%/50%_60%_40%_50%] bg-sun"
        />

        <p className="relative inline-block rounded-full bg-forest px-4 py-1 text-sm font-bold tracking-wide text-sun">
          ViralLens
        </p>
        <h1 className="relative mt-6 text-4xl leading-tight font-bold sm:text-5xl">
          Chat with your{' '}
          <span className="rounded-xl bg-sun px-2 box-decoration-clone">
            documents
          </span>
        </h1>
        <p className="relative mt-5 max-w-xl text-lg text-forest/80">
          Upload your documents and ask questions. Answers come from your
          content, with sources.
        </p>
        <p className="relative mt-8 inline-flex items-center gap-2 rounded-2xl border-2 border-teal/30 bg-paper px-4 py-2 text-sm text-teal">
          <span aria-hidden="true" className="size-2 rounded-full bg-teal" />
          Coming soon: sign-in, document upload and chat.
        </p>
      </section>
    </main>
  );
}
