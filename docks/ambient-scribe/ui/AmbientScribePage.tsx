import { manifest } from '../manifest';

export default function AmbientScribePage() {
  return (
    <section data-dock-page="ambient-scribe" className="p-gutter-xl flex flex-col gap-gutter-md">
      <h1 className="font-headline text-headline-lg text-light-on-surface">{manifest.name}</h1>
      <p className="font-body text-body-md text-light-on-surface-variant">{manifest.description}</p>
    </section>
  );
}
