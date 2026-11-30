/**
 * Weg-Rätsel: echte Fußwege (OpenStreetMap, Routendienst der FOSSGIS) werden in kleine
 * Kinder-Rätsel verwandelt ("Geht dorthin, wo euer Herz schlägt" = links).
 * Abgefragt werden nur die Koordinaten der Stationen, nie der eigene Standort.
 * Beim Tourstart wird alles einmal geladen und im Handy gespeichert (offline nutzbar).
 */
import { useSyncExternalStore } from 'react';
import type { LatLng, Poi } from '../data/types';
import { hashString } from '../data/util';
import { distance } from './geo';
import { loadJSON, saveJSON } from './storage';

const ROUTER = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';

/** Ein Abschnitt des Weges: an Punkt `at` etwas tun, danach `meters` gehen */
export interface WayStep {
  kind: 'depart' | 'turn' | 'continue' | 'end' | 'fork' | 'roundabout' | 'arrive';
  mod?: string;
  /** gleich danach noch einmal abbiegen ("rechts und gleich wieder links") */
  then?: string;
  exit?: number;
  meters: number;
  name: string;
  at: LatLng;
  bearing: number;
}

interface OsrmStep {
  distance: number;
  name: string;
  maneuver: { type: string; modifier?: string; location: [number, number]; bearing_after?: number; exit?: number };
}

const KIND: Record<string, WayStep['kind']> = {
  depart: 'depart',
  arrive: 'arrive',
  turn: 'turn',
  'end of road': 'end',
  fork: 'fork',
  roundabout: 'roundabout',
  rotary: 'roundabout',
  'roundabout turn': 'roundabout',
  'new name': 'continue',
  continue: 'continue',
  merge: 'turn',
  'on ramp': 'turn',
  'off ramp': 'turn',
  notification: 'continue',
};

/** OSRM-Schritte → wenige, gut sagbare Abschnitte */
export function buildSteps(osrm: OsrmStep[]): WayStep[] {
  const raw: WayStep[] = osrm.map((s) => ({
    kind: KIND[s.maneuver.type] ?? 'turn',
    mod: s.maneuver.modifier,
    exit: s.maneuver.exit,
    meters: s.distance,
    name: s.name,
    at: [s.maneuver.location[1], s.maneuver.location[0]],
    bearing: s.maneuver.bearing_after ?? 0,
  }));
  const out: WayStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const s = { ...raw[i] };
    const next = raw[i + 1];
    // geradeaus mit neuem Straßennamen: nur Meter zum vorigen Abschnitt zählen
    if (s.kind === 'continue' && (!s.mod || s.mod === 'straight') && out.length) {
      out[out.length - 1].meters += s.meters;
      continue;
    }
    // Mini-Abschnitt (< 20 m) vor einer weiteren Abbiegung: zusammenfassen
    if (s.kind !== 'arrive' && next && next.kind !== 'arrive' && s.meters < 20) {
      if (s.kind === 'depart') {
        out.push({ ...s, meters: next.meters, name: next.name, bearing: next.bearing, mod: undefined });
      } else {
        out.push({ ...s, then: next.mod, meters: next.meters, name: next.name, bearing: next.bearing });
      }
      i++;
      continue;
    }
    out.push(s);
  }
  return out;
}

// ---------- Texte ----------
const CARDINAL = ['Norden', 'Nordosten', 'Osten', 'Südosten', 'Süden', 'Südwesten', 'Westen', 'Nordwesten'];
export const cardinal = (b: number) => CARDINAL[Math.round((((b % 360) + 360) % 360) / 45) % 8];

/** Richtung als kleines Rätsel; `plain` ist die Auflösung */
const DIR: Record<string, { plain: string; riddles: string[] }> = {
  left: { plain: 'links abbiegen', riddles: ['geht in die Richtung, in der euer Herz schlägt', 'dreht euch dorthin, wo der Uhrzeiger um 9 Uhr steht'] },
  right: { plain: 'rechts abbiegen', riddles: ['geht auf die Seite, auf der euer Herz nicht schlägt', 'dreht euch dorthin, wo der Uhrzeiger um 3 Uhr steht'] },
  'slight left': { plain: 'leicht links halten', riddles: ['geht schräg weiter, wie der Uhrzeiger um 10 Uhr', 'haltet euch ein kleines bisschen zur Herz-Seite'] },
  'slight right': { plain: 'leicht rechts halten', riddles: ['geht schräg weiter, wie der Uhrzeiger um 2 Uhr', 'haltet euch ein kleines bisschen weg von der Herz-Seite'] },
  'sharp left': { plain: 'scharf links, fast zurück', riddles: ['dreht euch weit herum, wie der Uhrzeiger um 8 Uhr'] },
  'sharp right': { plain: 'scharf rechts, fast zurück', riddles: ['dreht euch weit herum, wie der Uhrzeiger um 4 Uhr'] },
  straight: { plain: 'geradeaus', riddles: ['geht weiter, wie der Uhrzeiger um 12 Uhr'] },
  uturn: { plain: 'umdrehen', riddles: ['dreht euch um, wie der Uhrzeiger um 6 Uhr'] },
};
const SHORT: Record<string, string> = { left: 'links', right: 'rechts', 'slight left': 'leicht links', 'slight right': 'leicht rechts', 'sharp left': 'scharf links', 'sharp right': 'scharf rechts', straight: 'geradeaus', uturn: 'zurück' };

export interface Hint {
  /** Rätsel oder Anweisung */
  text: string;
  /** Auflösung (nur wenn der Text ein Rätsel ist) */
  solution?: string;
  /** Straßenschild-Rätsel */
  sign?: string;
}

export interface HintContext {
  stride: number;
  kids: boolean;
  seed: number;
  /** Orte zum Orientieren (Spielplätze, Kunst, Stationen …) */
  landmarks: { coords: LatLng; label: string }[];
}

function stepsFor(m: number, ctx: HintContext): string {
  if (m < 25) return 'nur ein paar Schritte';
  const n = Math.max(10, Math.round(m / ctx.stride / 10) * 10);
  return `${n} ${ctx.kids ? 'Kinderschritte' : 'Schritte'}${m > 250 ? ` (etwa ${Math.round(m / 50) * 50} m)` : ''}`;
}
/** Straßenname mit passendem Artikel: "den Wiesendamm", "die Jarrestraße", "das Goldbekufer" */
export function streetWithArticle(name: string): string {
  if (/^(Am|An|Auf|Beim|Im|In|Hinter|Vor|Zum|Zur)\s/.test(name)) return `die Straße „${name}“`;
  const n = name.toLowerCase();
  if (/(ufer|feld|gehege)$/.test(n)) return `das ${name}`;
  if (/(straße|strasse|allee|chaussee|brücke|gasse|twiete|reihe|koppel|promenade|bahn|au|wiese|terrasse|insel)$/.test(n)) return `die ${name}`;
  return `den ${name}`;
}
const walk = (s: WayStep, ctx: HintContext) => `${stepsFor(s.meters, ctx)} ${s.name ? `${streetWithArticle(s.name)} entlang` : 'den Weg entlang'}`;
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function landmarkAt(at: LatLng, ctx: HintContext): string | null {
  let best: { label: string; d: number } | null = null;
  for (const l of ctx.landmarks) {
    const d = distance(l.coords, at);
    if (d < 35 && (!best || d < best.d)) best = { label: l.label, d };
  }
  return best?.label ?? null;
}

function signRiddle(name: string): string | undefined {
  const letters = name.replace(/[^A-Za-zÄÖÜäöüß]/g, '');
  if (letters.length < 4) return undefined;
  return `Straßenschild-Rätsel: Der Name dieser Straße fängt mit „${letters[0].toUpperCase()}“ an und hat ${letters.length} Buchstaben. Wer findet das Schild zuerst?`;
}

/** Ein Abschnitt als Rätsel-Hinweis (deterministisch je Tour, damit die Hinweise beim Neuladen gleich bleiben) */
export function hintFor(s: WayStep, i: number, ctx: HintContext, targetLabel: string): Hint {
  const pick = <T,>(list: T[]) => list[hashString(`${ctx.seed}-${i}-${s.at.join(',')}`) % list.length];
  const lm = landmarkAt(s.at, ctx);
  const sign = s.name && i % 3 === 1 ? signRiddle(s.name) : undefined;
  if (s.kind === 'depart') {
    const dir = cardinal(s.bearing);
    const north = dir === 'Norden' ? ' (dorthin, wo die rote Kompassnadel zeigt)' : '';
    return { text: `Los geht's${lm ? ` ${lm}` : ''}! Schaut nach ${dir}${north} und geht ${walk(s, ctx)}.`, sign: s.name ? signRiddle(s.name) : undefined };
  }
  if (s.kind === 'arrive') {
    const side = s.mod === 'left' ? 'auf der Herz-Seite (links)' : s.mod === 'right' ? 'auf der anderen Seite (rechts)' : 'direkt vor euch';
    return { text: `Fast geschafft! ${targetLabel} liegt jetzt ${side}. Schaut euch genau um!` };
  }
  const d = DIR[s.mod ?? 'straight'] ?? DIR.straight;
  const riddle = d.riddles.length ? pick(d.riddles) : d.plain;
  const where =
    s.kind === 'end'
      ? 'Die Straße endet'
      : s.kind === 'fork'
        ? 'An der Gabelung'
        : s.kind === 'roundabout'
          ? 'Am Kreisel'
          : s.kind === 'continue'
            ? 'Weiter vorn'
            : pick(['An der nächsten Ecke', 'An der Kreuzung', 'An der nächsten Abzweigung']);
  const at = lm ? ` ${lm}` : '';
  if (s.kind === 'roundabout') {
    return { text: `${where}${at}: Nehmt die ${s.exit ?? 1}. Ausfahrt. Dann ${walk(s, ctx)}.`, sign };
  }
  const then = s.then ? ` und gleich danach ${SHORT[s.then] ?? 'weiter'}` : '';
  return {
    text: `${where}${at}: ${cap(riddle)}${then}. Dann ${walk(s, ctx)}.`,
    solution: `${d.plain}${then}`,
    sign,
  };
}

// ---------- Laden und speichern ----------
const KEY = 'hh-hunt:dirs';
interface Store {
  id: string;
  legs: Record<number, WayStep[] | 'none'>;
}
let store: Store = loadJSON<Store>(KEY, { id: '', legs: {} });
const listeners = new Set<() => void>();
const save = () => {
  saveJSON(KEY, store);
  listeners.forEach((l) => l());
};

export async function fetchLeg(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<WayStep[] | null> {
  const url = `${ROUTER}/${from[1].toFixed(6)},${from[0].toFixed(6)};${to[1].toFixed(6)},${to[0].toFixed(6)}?steps=true&overview=false`;
  try {
    const r = await fetch(url, { signal });
    if (!r.ok) return null;
    const d = (await r.json()) as { code: string; routes?: { legs: { steps: OsrmStep[] }[] }[] };
    if (d.code !== 'Ok' || !d.routes?.[0]) return null;
    return buildSteps(d.routes[0].legs[0].steps);
  } catch {
    return null;
  }
}

/** Kurze Etappen brauchen kein Weg-Rätsel */
const MIN_LEG = 80;

/** Alle Etappen einer Tour vorladen (nacheinander, schonend für den freien Dienst) */
export async function prefetchDirections(id: string, points: LatLng[]): Promise<void> {
  if (typeof fetch === 'undefined' || navigator.onLine === false) return;
  if (store.id !== id) {
    store = { id, legs: {} };
    save();
  }
  for (let i = 1; i < points.length && i <= 40; i++) {
    if (store.legs[i]) continue;
    if (distance(points[i - 1], points[i]) < MIN_LEG) {
      store.legs[i] = 'none';
      continue;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    const steps = await fetchLeg(points[i - 1], points[i], ctl.signal);
    clearTimeout(t);
    if (steps) store.legs[i] = steps;
    save();
    await new Promise((r) => setTimeout(r, 350));
  }
}

/** Abschnitte der Etappe zum Stopp `index` (null = noch nicht geladen oder nicht nötig) */
export function useLeg(id: string, index: number): WayStep[] | null {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => store,
  );
  const leg = s.id === id ? s.legs[index] : undefined;
  return Array.isArray(leg) ? leg : null;
}

/** Orte, an denen man sich orientieren kann (keine Stationen: das würde spätere Ziele verraten) */
export function landmarksFrom(pois: Poi[]): HintContext['landmarks'] {
  const label: Partial<Record<Poi['kind'], (p: Poi) => string>> = {
    spielplatz: () => 'am Spielplatz',
    eis: () => 'an der Eisdiele',
    kunst: (p) => `am Kunstwerk „${p.title}“`,
    trinkwasser: () => 'am Trinkbrunnen',
  };
  return pois.filter((p) => label[p.kind]).map((p) => ({ coords: p.coords, label: label[p.kind]!(p) }));
}
