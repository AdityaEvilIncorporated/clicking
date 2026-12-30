import poster from './poster.webp';
import { FILM, HOSPITAL_NOTE } from './film';

export function Film() {
  const length = `${Math.floor(FILM.seconds / 60)} min ${FILM.seconds % 60} s`;
  return (
    <section id="film" className="bg-soma-ink text-white">
      <div className="st-wrap py-14 md:py-24">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-x-10 gap-y-2">
          <h2 className="st-h font-soma-head font-bold">One day at the clinic, on film.</h2>
          <p className="text-[20px]">{FILM.src ? length : 'Coming soon'}</p>
        </div>
        {FILM.src ? (
          <video
            className="aspect-video w-full bg-soma-ink"
            src={FILM.src}
            poster={poster}
            controls
            playsInline
            preload="none"
            aria-label="The Soma film"
          />
        ) : (
          <img
            className="aspect-video w-full"
            src={poster}
            width={1600}
            height={900}
            loading="lazy"
            decoding="async"
            alt="A frame of the film: a prescription is printed, sent to the patient’s phone and paid for."
          />
        )}
        {FILM.src && <p className="pt-3 text-[13px] text-soma-band">{HOSPITAL_NOTE}</p>}
      </div>
    </section>
  );
}
