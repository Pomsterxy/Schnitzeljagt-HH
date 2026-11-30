import { useEffect, useMemo, useState } from 'react';
import type { LatLng } from '../data/types';
import { POIS } from '../data';
import type { Game } from '../state/game';
import { hintFor, landmarksFrom, prefetchDirections, useLeg } from '../lib/directions';
import { distance } from '../lib/geo';
import { usePosition } from '../lib/location';
import { strideFor } from '../lib/pedometer';
import { youngestGroup } from '../lib/scoring';
import { play } from '../lib/feedback';
import { ReadAloud } from './ReadAloud';

const LANDMARKS = landmarksFrom(POIS);

/**
 * Weg-Rätsel: der Weg zum nächsten Ziel als kleine Rätsel, ein Hinweis nach dem anderen.
 * Kommt ihr an die nächste Abbiegung, springt der Hinweis per GPS von selbst weiter.
 */
export function WayRiddle({ game, points, targetLabel }: { game: Game; points: LatLng[]; targetLabel: string }) {
  const leg = game.index + 1;
  const steps = useLeg(game.id, leg);
  const pos = usePosition();
  const [at, setAt] = useState(0);
  const [solved, setSolved] = useState<Record<number, boolean>>({});
  const youngest = youngestGroup(game.team.members.map((m) => m.age));

  // Ältere Touren oder vorher kein Netz: jetzt nachladen
  useEffect(() => {
    if (!steps) void prefetchDirections(game.id, points);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game.id, leg]);

  const hints = useMemo(
    () =>
      steps?.map((s, i) => hintFor(s, i, { stride: strideFor(youngest), kids: youngest === 'kids', seed: game.config.seed + game.index, landmarks: LANDMARKS }, targetLabel)) ?? [],
    [steps, youngest, game.config.seed, game.index, targetLabel],
  );

  // An der nächsten Abbiegung angekommen? Dann zum nächsten Hinweis
  useEffect(() => {
    if (!steps || !pos.coords) return;
    for (let k = steps.length - 1; k > at; k--) {
      if (distance(pos.coords, steps[k].at) < Math.max(20, Math.min(pos.accuracy, 40))) {
        setAt(k);
        play('tap');
        break;
      }
    }
  }, [pos.coords, pos.accuracy, steps, at]);

  if (!steps || hints.length < 2) return null;
  const h = hints[Math.min(at, hints.length - 1)];
  const go = (k: number) => {
    play('tap');
    setAt(Math.max(0, Math.min(hints.length - 1, k)));
  };

  return (
    <section className="card way-riddle" data-testid="way-riddle" aria-live="polite">
      <div className="way-head">
        <span className="caption">🧭 Weg-Rätsel</span>
        <span className="way-count">
          Hinweis {at + 1} von {hints.length}
        </span>
      </div>
      <div className="way-dots" aria-hidden="true">
        {hints.map((_, k) => (
          <i key={k} className={k < at ? 'done' : k === at ? 'now' : ''} />
        ))}
      </div>
      <div key={at} className="way-body">
        <p className="way-text" data-testid="way-text">
          {h.text}
        </p>
        {h.sign && <p className="way-sign">{h.sign}</p>}
        {h.solution &&
          (solved[at] ? (
            <p className="way-solution">→ {h.solution}</p>
          ) : (
            <button type="button" className="btn small way-solve" onClick={() => { play('tap'); setSolved((x) => ({ ...x, [at]: true })); }}>
              Auflösen
            </button>
          ))}
      </div>
      <div className="way-nav">
        <button type="button" className="btn small" disabled={at === 0} aria-label="Voriger Hinweis" onClick={() => go(at - 1)}>
          ‹
        </button>
        <ReadAloud text={h.text + (h.sign ? ' ' + h.sign : '')} label="Hinweis vorlesen" />
        <button type="button" className="btn small primary way-next" data-testid="way-next" disabled={at >= hints.length - 1} onClick={() => go(at + 1)}>
          Geschafft, nächster Hinweis ›
        </button>
      </div>
      <small className="way-credit">Wege: © OpenStreetMap-Mitwirkende, Routing FOSSGIS</small>
    </section>
  );
}
