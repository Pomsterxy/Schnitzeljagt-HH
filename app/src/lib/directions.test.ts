import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/osrm-foot.json';
import { buildSteps, cardinal, hintFor, streetWithArticle, type HintContext } from './directions';

const steps = buildSteps(fixture.routes[0].legs[0].steps as unknown as Parameters<typeof buildSteps>[0]);
const ctx: HintContext = { stride: 0.5, kids: true, seed: 7, landmarks: [{ coords: [53.58991, 10.016091], label: 'am Spielplatz' }] };

describe('Weg-Rätsel', () => {
  it('fasst Mini-Abschnitte zusammen und behält die Gesamtstrecke', () => {
    expect(steps[0].kind).toBe('depart');
    expect(steps[steps.length - 1].kind).toBe('arrive');
    expect(steps.length).toBeLessThan(fixture.routes[0].legs[0].steps.length);
    // der 2-m-Start wird mit der ersten Abbiegung zusammengelegt
    expect(steps[0].meters).toBeGreaterThan(20);
    const total = steps.reduce((a, s) => a + s.meters, 0);
    expect(Math.abs(total - fixture.routes[0].distance)).toBeLessThan(40);
    // "rechts und gleich wieder links" wird zu einem Hinweis
    expect(steps.some((s) => s.then)).toBe(true);
  });
  it('macht aus Abbiegungen Rätsel mit Auflösung, Schritten, Orten und Straßenschildern', () => {
    const hints = steps.map((s, i) => hintFor(s, i, ctx, 'Euer Ziel'));
    for (const h of hints) expect(h.text.length).toBeGreaterThan(15);
    expect(hints[0].text).toMatch(/Schaut nach (Norden|Nordosten|Osten|Südosten|Süden|Südwesten|Westen|Nordwesten)/);
    expect(hints.slice(1, -1).every((h) => h.solution)).toBe(true);
    expect(hints.some((h) => /Kinderschritte/.test(h.text))).toBe(true);
    expect(hints.some((h) => /am Spielplatz/.test(h.text))).toBe(true);
    expect(hints.some((h) => h.sign && /fängt mit „[A-ZÄÖÜ]“ an/.test(h.sign))).toBe(true);
    expect(hints[hints.length - 1].text).toMatch(/Euer Ziel liegt jetzt/);
    // gleiche Tour, gleiche Hinweise
    expect(steps.map((s, i) => hintFor(s, i, ctx, 'Ziel').text)).toEqual(steps.map((s, i) => hintFor(s, i, ctx, 'Ziel').text));
  });
  it('setzt passende Artikel vor Straßennamen', () => {
    expect(streetWithArticle('Wiesendamm')).toBe('den Wiesendamm');
    expect(streetWithArticle('Jarrestraße')).toBe('die Jarrestraße');
    expect(streetWithArticle('Goldbekufer')).toBe('das Goldbekufer');
    expect(streetWithArticle('Jean-Paul-Weg')).toBe('den Jean-Paul-Weg');
    expect(streetWithArticle('Am Stadtpark')).toBe('die Straße „Am Stadtpark“');
  });
  it('kennt die Himmelsrichtungen', () => {
    expect(cardinal(0)).toBe('Norden');
    expect(cardinal(95)).toBe('Osten');
    expect(cardinal(229)).toBe('Südwesten');
    expect(cardinal(359)).toBe('Norden');
  });
});
