import { CircleCheck } from 'lucide-react';

export default function App() {
  return (
    <main className="flex min-h-dvh flex-col bg-app text-fg">
      <header className="flex h-11 items-center border-b border-line bg-surface px-4">
        <h1 className="text-[15px] font-semibold">Ringkasin</h1>
      </header>
      <section className="flex flex-1 items-center justify-center">
        <p className="flex items-center gap-2 text-[13px] text-muted">
          <CircleCheck
            size={16}
            strokeWidth={1.5}
            className="text-status-done"
            aria-hidden="true"
          />
          <span role="status">Fondasi siap</span>
        </p>
      </section>
    </main>
  );
}
