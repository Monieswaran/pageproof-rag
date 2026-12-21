import Link from 'next/link';

const steps = [
  { title: 'Add your documents', text: 'Upload reports, papers and notes.' },
  {
    title: 'Ask a question',
    text: 'Write it the way you would ask a colleague.',
  },
  {
    title: 'Check the source',
    text: 'Each answer points to the passage it came from.',
  },
];

export default function Home() {
  return (
    <div className="graph-paper min-h-screen">
      <header className="glass sticky top-0 z-10 border-b border-forest/15">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <Link
            href="/"
            className="text-lg font-bold tracking-[-0.01em] text-forest"
          >
            PageProof
          </Link>
          <nav aria-label="Account" className="flex items-center gap-1">
            <Link
              href="/login"
              className="rounded-control px-3 py-2 font-bold hover:text-teal"
            >
              Log in
            </Link>
            <Link
              href="/signup"
              className="rounded-control bg-forest px-4 py-2 font-bold text-white hover:bg-teal"
            >
              Sign up
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl gap-16 px-6 pt-14 pb-24 lg:grid-cols-[1fr_1.1fr] lg:items-center lg:pt-24">
        <div>
          <h1 className="max-w-[11ch] text-5xl leading-[1.02] font-bold tracking-[-0.025em] sm:text-6xl">
            Ask your documents.
          </h1>
          <p className="mt-6 max-w-[36ch] text-xl leading-relaxed text-forest/85">
            Every answer shows the passage it came from, so you can check it in
            seconds instead of rereading the whole file.
          </p>
          <div className="mt-9 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="rounded-control bg-forest px-6 py-3 font-bold text-white hover:bg-teal"
            >
              Create an account
            </Link>
            <Link
              href="/login"
              className="rounded-control border border-forest px-6 py-3 font-bold hover:bg-white"
            >
              Log in
            </Link>
          </div>
        </div>

        <ExampleAnswer />

        <ol className="grid border-t border-forest/25 sm:grid-cols-3 lg:col-span-2">
          {steps.map((step, i) => (
            <li
              key={step.title}
              className="border-b border-forest/25 py-5 sm:border-b-0 sm:border-l sm:px-6 sm:first:border-l-0 sm:first:pl-0"
            >
              <span className="font-bold text-teal tabular-nums">{i + 1}</span>
              <p className="mt-1 text-lg font-bold">{step.title}</p>
              <p className="mt-1 text-forest/75">{step.text}</p>
            </li>
          ))}
        </ol>
      </main>
    </div>
  );
}

/** Sample content: a document page with a cited sentence and the answer that cites it. */
function ExampleAnswer() {
  return (
    <figure>
      <div
        role="img"
        aria-label="Example: an answer that cites the highlighted sentence it came from"
        className="relative sm:pb-16 sm:pl-10"
      >
        <article className="border border-forest/25 bg-white p-7 shadow-glass sm:p-9">
          <div className="flex justify-between gap-4 text-sm text-forest/70">
            <span>Operations review, Q3</span>
            <span>Page 4</span>
          </div>
          <h2 className="mt-6 text-xl font-bold">Delivery times</h2>
          <p className="mt-3 leading-relaxed text-forest/80">
            Average delivery time fell from 4.1 to 3.2 days over the quarter.{' '}
            <span className="source-highlight text-forest">
              The drop followed the move of evening dispatch to the new Leeds
              depot in August.
            </span>{' '}
            Returns held steady at 2.4%.
          </p>
          <p className="mt-3 leading-relaxed text-forest/80">
            Calls about late orders fell by a fifth. The northern routes still
            run a day behind the south, and the team plans to review driver
            shifts there before the winter peak.
          </p>
          <p className="mt-3 leading-relaxed text-forest/80">
            Fuel costs rose 6% on the new routes, partly offset by fewer failed
            first deliveries.
          </p>
        </article>

        <div className="glass mt-4 border border-forest/25 p-5 shadow-glass sm:absolute sm:bottom-0 sm:left-0 sm:mt-0 sm:w-[78%]">
          <p className="font-bold">Why did delivery times improve in Q3?</p>
          <p className="mt-2 leading-relaxed">
            Evening dispatch moved to the new Leeds depot in August, and
            deliveries got faster from then on.
            <span className="ml-1.5 inline-grid size-5 place-items-center border border-forest/40 bg-sun align-[0.1em] text-xs font-bold">
              1
            </span>
          </p>
          <p className="mt-3 border-t border-forest/15 pt-2 text-sm text-forest/75">
            <span className="mr-1.5 bg-sun px-1 font-bold text-forest">1</span>
            Operations review, Q3, page 4
          </p>
        </div>
      </div>
      <figcaption className="mt-3 text-sm text-forest/70">
        Example of an answer and its source.
      </figcaption>
    </figure>
  );
}
