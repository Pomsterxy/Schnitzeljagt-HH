import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgeGroup, LatLng, Poi, Station, Task } from '../data/types';
import { bearing, distance, formatDistance, isWithinUnlock, temperature, type Temperature } from '../lib/geo';
import { enableCompass, setSimulatedPosition, startTracking, usePosition } from '../lib/location';
import { POINTS, tasksFor, youngestGroup } from '../lib/scoring';
import { play, setSoundOn, useSoundOn } from '../lib/feedback';
import { estimateSteps, formatSteps, startPedometer, strideFor } from '../lib/pedometer';
import {
  abandonGame,
  addActivity,
  finishGame,
  finishedStations,
  currentStop,
  nextStop,
  reachWaypoint,
  resolveStop,
  WAYPOINT_POINTS,
  spendHelp,
  stopCoords,
  stopKey,
  tourStats,
  trackPosition,
  treasureFound,
  unlockStop,
  useGame,
  type Game,
} from '../state/game';
import { MapView } from '../components/MapView';
import { Gallery } from '../components/Gallery';
import { PinDialog } from '../components/PinDialog';
import { ReadAloud } from '../components/ReadAloud';
import { WayRiddle } from '../components/WayRiddle';
import { prefetchDirections } from '../lib/directions';
import { TaskCard } from '../components/TaskCard';
import { NearbyCaches } from '../components/NearbyCaches';
import { Breath } from '../components/Breath';
import { Compass } from '../components/Compass';
import { DotLoader, RollingNumber } from '../components/Micro';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { formatDegMin } from '../lib/cache';
import { encodeTour, shareLink, tourLink } from '../lib/share';
import { encodeResult, resultLink, tourFingerprint, type TeamResult } from '../lib/results';
import type { RouteStop } from '../lib/route';
import { backdropClose } from '../lib/backdrop';
import { setPowerSave, usePowerSave, watchBattery } from '../lib/power';
import { prefetchTour, useTilePrefetch } from '../lib/prefetch';
import { ReportButton } from '../components/ReportButton';
import { celebrateArrival, celebratePause, celebrateWaypoint } from '../lib/effects';
import { WALK_GAMES } from '../data/walk-games';
import { TalkCard } from '../components/TalkCard';
import { STATION_TALK, talksForTour, type TalkPool } from '../data/talk';
import { POI_CAPTION, POI_EMOJI, STATION_BY_ID } from '../data';
import { DENKMAL_SOURCE } from '../data/open';
import { WaypointExtras, extraCards, useNearestTree } from '../components/WaypointExtras';
import { FamilyGameCard } from '../components/FamilyGameCard';
import { Lilli, LilliSays } from '../components/Lilli';
import { Icon } from '../components/Icon';
import { FinalView, Notebook } from './FinalView';
import { CACHE_CLUES } from '../data/cache-clues';
import { LETTERS } from '../lib/cache';

function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let lock: { release: () => Promise<void> } | null = null;
    const req = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
        lock = (await nav.wakeLock?.request('screen')) ?? null;
      } catch {
        /* nicht unterstützt */
      }
    };
    void req();
    const onVis = () => document.visibilityState === 'visible' && void req();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void lock?.release();
    };
  }, [enabled]);
}


export function Play({ onFinish, onHome, onBack }: { onFinish: () => void; onHome: () => void; onBack?: () => void }) {
  const { game } = useGame();
  const pos = usePosition();
  const sound = useSoundOn();
  const [menu, setMenu] = useState(false);
  const [quit, setQuit] = useState(false);
  const [pinFor, setPinFor] = useState<null | 'unlock' | 'skip' | 'parent'>(null);
  const [parentView, setParentView] = useState(false);
  const [notebook, setNotebook] = useState(false);
  const powerSave = usePowerSave();
  const tiles = useTilePrefetch();
  // Karten der Tour für offline vorladen (einmal pro Tour)
  useEffect(() => {
    if (!game) return;
    const t = setTimeout(() => {
      void prefetchTour(game.id, game.config.start, game.stops.map(stopCoords));
      // Weg-Rätsel für alle Etappen (nur Koordinaten der Ziele, nicht der eigene Standort)
      void prefetchDirections(game.id, [game.config.start, ...game.stops.map(stopCoords)]);
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game?.id]);
  useWakeLock(!powerSave);
  // Akku-Warnung (Android/Chrome; iPhones geben den Akkustand nicht heraus)
  const [lowBattery, setLowBattery] = useState<number | null>(null);
  const [batteryDismissed, setBatteryDismissed] = useState(false);
  useEffect(() => watchBattery((level, charging) => setLowBattery(!charging && level <= 0.2 ? Math.round(level * 100) : null)), []);

  // Dezenter Schrittzähler + reine Spielzeit (nur solange die Tour offen und sichtbar ist)
  useEffect(() => {
    let last = Date.now();
    const stop = startPedometer((n) => addActivity(n, 0));
    const tick = setInterval(() => {
      const now = Date.now();
      if (document.visibilityState === 'visible') addActivity(0, now - last);
      last = now;
    }, 15000);
    const onVis = () => {
      if (document.visibilityState === 'visible') last = Date.now();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      const now = Date.now();
      if (document.visibilityState === 'visible') addActivity(0, now - last);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVis);
      stop();
    };
  }, []);

  useEffect(() => {
    startTracking();
  }, []);

  useEffect(() => {
    if (pos.coords) trackPosition(pos.coords, pos.accuracy);
  }, [pos.coords, pos.accuracy]);

  const stop = game ? currentStop(game) : undefined;

  useEffect(() => {
    if (game && !stop) onFinish();
  }, [game, stop, onFinish]);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [game?.index]);

  if (!game || !stop) return null;
  const key = stopKey(stop);
  const ss = game.stopStates[key];
  const { station, poi } = resolveStop(stop);
  const stationNo = game.stops.slice(0, game.index + 1).filter((s) => s.kind === 'station').length;
  const stationTotal = game.stops.filter((s) => s.kind === 'station').length;
  const quiet = station?.mode === 'quiet';
  const night = stop.kind === 'final';
  const hasFinal = game.stops.some((x) => x.kind === 'final');

  return (
    <div className={`screen play${quiet ? ' quiet-screen' : ''}${night ? ' night' : ''}`} data-target={stopCoords(stop).join(',')}>
      <header className="play-head" style={night ? { background: 'rgba(11,18,32,0.8)' } : quiet ? { background: 'rgba(238,237,234,0.85)' } : undefined}>
        <button
          type="button"
          className="icon-btn plain back-btn"
          data-testid="tour-back"
          aria-label="Zurück (Spielstand bleibt)"
          onClick={() => {
            play('tap');
            (onBack ?? onHome)();
          }}
          style={night ? { background: 'rgba(255,255,255,0.12)', color: '#fff' } : undefined}
        >
          <Icon name="back" size={20} width={2.6} />
        </button>
        <button type="button" className="icon-btn plain" onClick={() => { play('tap'); setMenu(true); }} aria-label="Menü" style={night ? { background: 'rgba(255,255,255,0.12)', color: '#fff' } : undefined}>
          <Icon name="more" size={20} width={3} />
        </button>
        <div className="mid">
          <span className="caption" style={night ? { color: 'rgba(255,255,255,0.7)' } : undefined}>
            {stop.kind === 'station' ? `Station ${stationNo} von ${stationTotal}` : stop.kind === 'final' ? 'Schatz-Finale' : stop.kind === 'waypoint' ? 'Zwischenziel' : 'Pause'} · {game.team.avatar} {game.team.name}
          </span>
          <div className="segments">
            {game.stops.map((_, i) => (
              <div key={i} className={i < game.index ? 'done' : i === game.index ? 'now' : ''} style={night && i < game.index ? { background: '#fff' } : undefined} />
            ))}
          </div>
        </div>
        <span className="points-pill" data-testid="score">
          <Icon name="star" size={15} color="var(--gold)" />
          <span key={game.points} className="bump">
            <RollingNumber value={game.points} />
          </span>
        </span>
      </header>

      {/* Neues Ziel gleitet von rechts herein */}
      <div key={key} className="stop-enter">
        {station && !ss?.unlockedBy && <Navigate game={game} station={station} onPin={() => setPinFor('unlock')} />}
        {station && ss?.unlockedBy && <StationView game={game} station={station} hasFinal={hasFinal} />}
        {poi && stop.kind === 'pause' && <PauseView game={game} poi={poi} />}
        {poi && stop.kind === 'waypoint' && <WaypointView game={game} poi={poi} />}
        {poi && stop.kind === 'final' && <FinalView game={game} poi={poi} onPin={() => setPinFor('unlock')} />}
      </div>

      {lowBattery !== null && !batteryDismissed && (
        <div className="battery-banner slidedown" role="status" data-testid="battery-banner">
          <LilliSays mood="happy">
            Der Akku hat nur noch {lowBattery} %. {powerSave ? 'Der Stromsparmodus ist schon an.' : 'Soll ich Strom sparen? Der Bildschirm darf dann ausgehen.'}
          </LilliSays>
          <div className="battery-actions">
            {!powerSave && (
              <button type="button" className="btn primary small" onClick={() => { setPowerSave(true); setBatteryDismissed(true); }}>
                Strom sparen
              </button>
            )}
            <button type="button" className="btn small" onClick={() => setBatteryDismissed(true)}>
              Okay
            </button>
          </div>
        </div>
      )}

      {pos.simulated && <SimPanel target={stopCoords(stop)} radius={station?.radius ?? WAYPOINT_RADIUS} />}

      {menu && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Menü" {...backdropClose(() => setMenu(false))}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="grabber" />
            <h3>Menü</h3>
            <p className="muted" data-testid="menu-steps">
              {(game.steps ?? 0) > 0
                ? `${formatSteps(game.steps ?? 0)} Schritte`
                : `ca. ${formatSteps(estimateSteps(game.meters, strideFor(youngestGroup(game.team.members.map((m) => m.age)))))} Schritte`}{' '}
              · {formatDistance(game.meters)} · GPS: {pos.status === 'ok' ? `±${Math.round(pos.accuracy)} m` : pos.status}
            </p>
            {tiles && (
              <p className="muted" data-testid="tiles-status" style={{ fontSize: 13 }}>
                {tiles.running ? `Offline-Karten werden gespeichert … ${Math.round((tiles.done / Math.max(tiles.total, 1)) * 100)} %` : 'Offline-Karten für diese Tour gespeichert'}
              </p>
            )}
            <div className="sheet-list">
              {hasFinal && (
                <button type="button" onClick={() => { setMenu(false); setNotebook(true); }}>
                  <Icon name="notebook" size={20} color="var(--accent)" /> Cache-Notizbuch ({(game.cacheLetters ?? []).length})
                </button>
              )}
              {station && !ss?.unlockedBy && (
                <button type="button" onClick={() => { setMenu(false); setPinFor('unlock'); }}>
                  <Icon name="lock" size={20} color="var(--accent)" /> Station mit Eltern-PIN freischalten
                </button>
              )}
              <button type="button" onClick={() => { setMenu(false); setPinFor('skip'); }}>
                <Icon name="skip" size={20} color="var(--accent)" /> Diesen Stopp überspringen (Eltern-PIN)
              </button>
              {hasFinal && (
                <button type="button" data-testid="parent-treasure" onClick={() => { setMenu(false); setPinFor('parent'); }}>
                  <Icon name="lock" size={20} color="var(--accent)" /> Für Eltern: Wo liegt der Schatz? (Eltern-PIN)
                </button>
              )}
              <button type="button" role="switch" aria-checked={powerSave} data-testid="power-toggle" onClick={() => setPowerSave(!powerSave)}>
                <Icon name="steps" size={20} color="var(--accent)" /> Stromsparmodus {powerSave ? 'ausschalten' : 'einschalten'}
              </button>
              <button type="button" onClick={() => void enableCompass()}>
                <Icon name="compass" size={20} color="var(--accent)" /> Kompass des Handys aktivieren
              </button>
              <button type="button" onClick={() => setSoundOn(!sound)}>
                <Icon name={sound ? 'speaker' : 'mute'} size={20} color="var(--accent)" /> Ton {sound ? 'ausschalten' : 'einschalten'}
              </button>
              <button type="button" onClick={onHome}>
                <Icon name="pause" size={20} color="var(--accent)" /> Pause – zum Hauptmenü (Spielstand bleibt)
              </button>
              <button type="button" data-testid="menu-share" onClick={() => void shareGame(game)}>
                <Icon name="route" size={20} color="var(--accent)" /> Diese Tour mit Freunden teilen
              </button>
              <button type="button" className="danger-row" data-testid="quit-tour" onClick={() => { setMenu(false); setQuit(true); }}>
                <Icon name="close" size={20} color="#DC2626" /> Tour abbrechen oder löschen
              </button>
            </div>
            <button type="button" className="btn" onClick={() => setMenu(false)}>
              Schließen
            </button>
          </div>
        </div>
      )}

      {quit && (
        <ConfirmSheet
          title="Tour abbrechen?"
          text={`Ihr habt ${game.points} Punkte gesammelt. Ihr könnt die Tour jetzt beenden und die Punkte behalten oder sie komplett löschen.`}
          onClose={() => setQuit(false)}
          actions={[
            {
              label: 'Jetzt beenden, Punkte behalten',
              tone: 'primary',
              testId: 'quit-keep',
              onClick: () => {
                setQuit(false);
                finishGame();
                onFinish();
              },
            },
            {
              label: 'Tour löschen',
              tone: 'danger',
              testId: 'quit-delete',
              onClick: () => {
                setQuit(false);
                abandonGame();
                onHome();
              },
            },
          ]}
        />
      )}

      {notebook && (
        <div className="overlay" role="dialog" aria-modal="true" {...backdropClose(() => setNotebook(false))}>
          <div className="dialog light" onClick={(e) => e.stopPropagation()}>
            <div className="grabber" />
            <h3>Cache-Notizbuch</h3>
            <p className="muted">Diese Zahlen braucht ihr am Ende, um die Koordinaten des Schatzes zu berechnen.</p>
            <Notebook game={game} />
            <button type="button" className="btn" onClick={() => setNotebook(false)}>
              Schließen
            </button>
          </div>
        </div>
      )}

      {parentView && <ParentTreasure game={game} onClose={() => setParentView(false)} />}

      {pinFor && (
        <PinDialog
          title={pinFor === 'unlock' ? 'Station freischalten' : pinFor === 'parent' ? 'Nur für Eltern' : 'Stopp überspringen'}
          text={
            pinFor === 'unlock'
              ? 'Ihr steht am Ziel, aber das GPS will nicht? Ein Erwachsener kann mit der PIN freischalten.'
              : pinFor === 'parent'
                ? 'Hier seht ihr, wo der Schatz liegt – zum Beispiel, um dort vorher heimlich eine kleine Überraschung zu verstecken. Kinder bitte weggucken!'
                : 'Der Ort ist gesperrt, zu weit oder es regnet in Strömen? Mit der PIN geht es direkt zum nächsten Stopp.'
          }
          pin={game.config.pin}
          onCancel={() => setPinFor(null)}
          onOk={() => {
            if (pinFor === 'parent') {
              setParentView(true);
            } else if (pinFor === 'unlock') {
              if (stop.kind === 'final') {
                play('treasure');
                treasureFound('pin');
              } else {
                play(quiet ? 'soft' : 'found');
                unlockStop('pin');
              }
            } else nextStop(true);
            setPinFor(null);
          }}
        />
      )}
    </div>
  );
}

const TEMP_STYLE: Record<Temperature, { bg: string; fill: string; ink: string; level: number; text: string }> = {
  eiskalt: { bg: '#E3F0FF', fill: '#0A84FF', ink: '#0A4FA3', level: 10, text: 'Ganz weit weg.' },
  kalt: { bg: '#E8F3FB', fill: '#4E9BD6', ink: '#1F5F8F', level: 28, text: 'Noch ein ganzes Stück.' },
  lauwarm: { bg: '#EEF6E4', fill: '#7FAE3A', ink: '#3E5F14', level: 45, text: 'Ihr kommt näher.' },
  warm: { bg: '#FFF4E5', fill: '#F59E0B', ink: '#9A3412', level: 62, text: 'Ihr seid auf dem richtigen Weg.' },
  heiß: { bg: '#FFE8DD', fill: '#F97316', ink: '#9A3412', level: 82, text: 'Ganz nah dran!' },
  kochend: { bg: '#FDE2E1', fill: '#DC2626', ink: '#991B1B', level: 100, text: 'Ihr seid fast da!' },
};

function Navigate({ game, station, onPin }: { game: Game; station: Station; onPin: () => void }) {
  const pos = usePosition();
  const ss = game.stopStates[stopKey(currentStop(game)!)];
  const dist = pos.coords ? distance(pos.coords, station.coords) : null;
  const [hotUntil, setHotUntil] = useState(0);
  const [view, setView] = useState<'compass' | 'map'>('compass');
  const [, force] = useState(0);
  const nearSince = useRef<number | null>(null);
  const [showFallback, setShowFallback] = useState(false);
  const adventure = game.config.nav === 'adventure';
  const quiet = station.mode === 'quiet';
  const mapAllowed = !adventure || (ss?.mapPeek ?? 0) > 0;
  const compassAllowed = !adventure || quiet || (ss?.mapPeek ?? 0) > 0;

  useEffect(() => {
    if (dist !== null && isWithinUnlock(dist, station.radius, pos.accuracy)) {
      play(quiet ? 'soft' : 'found');
      unlockStop('gps');
    }
  }, [dist, pos.accuracy, station.radius, quiet]);

  useEffect(() => {
    const near = dist !== null && dist <= station.radius * 2.5 + Math.min(pos.accuracy, 60);
    if (near) {
      if (nearSince.current === null) nearSince.current = Date.now();
    } else nearSince.current = null;
    const t = setInterval(() => {
      if (nearSince.current && Date.now() - nearSince.current > 45000) setShowFallback(true);
      force((x) => x + 1);
    }, 1000);
    return () => clearInterval(t);
  }, [dist, pos.accuracy, station.radius]);

  const gpsBroken = pos.status === 'denied' || pos.status === 'unavailable';
  const hot = Date.now() < hotUntil && dist !== null;
  const brg = pos.coords ? bearing(pos.coords, station.coords) : 0;
  const wayfindingFree = !adventure || quiet || (dist !== null && dist < 250);
  const temp = dist !== null ? temperature(dist) : null;
  const showWay = ss?.wayfinding || !adventure;

  return (
    <div className="navigate" style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
      <div className="card riddle-card rise">
        <Lilli size={46} mood={quiet ? 'quiet' : 'happy'} />
        <div style={{ flex: 1 }}>
          <div className="kicker" style={quiet ? { color: 'var(--quiet-2)' } : undefined}>
            {quiet ? 'Ein Ort zum Erinnern' : adventure ? 'Lillis Rätsel' : station.title}
          </div>
          <p className="riddle" data-testid="riddle">
            {station.riddle}
          </p>
        </div>
        <ReadAloud text={station.riddle} label="Rätsel vorlesen" />
      </div>

      <WayRiddle game={game} points={[game.config.start, ...game.stops.map(stopCoords)]} targetLabel={adventure && !quiet ? 'Das Ziel' : `„${station.title}“`} />

      {showWay && (
        <details className="wayfinding slidedown" open={adventure}>
          <summary>
            <strong>Wegbeschreibung</strong>
          </summary>
          <p style={{ marginTop: 4 }}>{station.wayfinding}</p>
        </details>
      )}

      {hot && temp && (
        <div className="temp-banner slidedown" style={{ background: TEMP_STYLE[temp].bg, color: TEMP_STYLE[temp].ink }} data-testid="temperature">
          <div className="thermo">
            <div style={{ height: `${TEMP_STYLE[temp].level}%`, background: TEMP_STYLE[temp].fill }} />
          </div>
          <div>
            <strong>{temp[0].toUpperCase() + temp.slice(1)}!</strong>
            <div style={{ fontSize: 14 }}>{TEMP_STYLE[temp].text}</div>
          </div>
        </div>
      )}

      {mapAllowed && compassAllowed && dist !== null && (
        <div className="segmented" role="group" aria-label="Ansicht">
          <div className="thumb" style={{ width: 'calc(50% - 2px)', left: view === 'compass' ? 2 : '50%' }} />
          <button type="button" aria-pressed={view === 'compass'} onClick={() => { play('select'); setView('compass'); }}>
            Kompass
          </button>
          <button type="button" aria-pressed={view === 'map'} onClick={() => { play('select'); setView('map'); }}>
            Karte
          </button>
        </div>
      )}

      {dist !== null && compassAllowed && view === 'compass' && <Compass dist={dist} brg={brg} heading={pos.heading} />}
      {mapAllowed && (view === 'map' || dist === null || !compassAllowed) && (
        <div className="rise">
          <MapView
            markers={[{ id: station.id, coords: station.coords, emoji: quiet ? '🕯️' : '🎯', active: true }]}
            me={pos.coords}
            accuracy={pos.accuracy}
            target={station.coords}
            radius={station.radius}
            fit={pos.coords && dist !== null && dist < 4000 ? [pos.coords, station.coords] : [station.coords]}
            onMapClick={pos.simulated ? setSimulatedPosition : undefined}
            height={340}
          />
        </div>
      )}
      {!compassAllowed && !mapAllowed && (
        <div className="card rise" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Lilli size={70} mood="happy" />
          <p style={{ fontSize: 15, lineHeight: 1.45 }}>
            Abenteuer-Modus: keine Karte, kein Pfeil. Folgt dem Rätsel! Wenn ihr nicht weiterkommt, helfen Heiß/Kalt und der Tipp.
          </p>
        </div>
      )}

      <div className="gps-note">
        {pos.status === 'waiting' && (
          <p>
            Suche GPS-Signal <DotLoader />
          </p>
        )}
        {gpsBroken && (
          <p className="error">
            Kein GPS ({pos.status === 'denied' ? 'Zugriff verweigert' : 'nicht verfügbar'}). Erlaubt den Standort in den Einstellungen oder nutzt die
            Eltern-PIN.
          </p>
        )}
        {pos.coords && pos.accuracy > 40 && <p>GPS ist gerade ungenau (±{Math.round(pos.accuracy)} m). Geht ein paar Schritte ins Freie.</p>}
      </div>

      <div className="action-bar">
        <div className="action-grid">
          <button
            type="button"
            className="action warm"
            aria-label="Heiß oder kalt?"
            disabled={dist === null}
            onClick={() => {
              spendHelp('hotCold');
              play('select');
              setHotUntil(Date.now() + 20000);
            }}
          >
            <Icon name="thermo" size={20} />
            Heiß/Kalt
            <small>{adventure && !quiet ? `−${POINTS.hotCold} Punkte` : 'gratis'}</small>
          </button>
          {adventure && !mapAllowed ? (
            <button
              type="button"
              className="action teal"
              onClick={() => {
                if (!ss?.wayfinding) {
                  spendHelp('wayfinding', wayfindingFree);
                  play('select');
                } else {
                  play('select');
                  spendHelp('mapPeek');
                }
              }}
            >
              <Icon name={ss?.wayfinding ? 'map' : 'bulb'} size={20} />
              {ss?.wayfinding ? 'Karte' : 'Tipp'}
              <small>{ss?.wayfinding ? `−${POINTS.mapPeek} Punkte` : wayfindingFree ? 'gratis' : `−${POINTS.hint} Punkte`}</small>
            </button>
          ) : (
            <button type="button" className="action teal" onClick={() => void enableCompass()}>
              <Icon name="compass" size={20} />
              Kompass
              <small>Handy drehen</small>
            </button>
          )}
          <button type="button" className="action grey" onClick={() => { play('tap'); onPin(); }} style={showFallback || gpsBroken ? { background: '#FFF4E5' } : undefined}>
            <Icon name="pin" size={20} />
            Wir sind da
            <small>Eltern-PIN</small>
          </button>
        </div>
      </div>
    </div>
  );
}

function StationView({ game, station, hasFinal }: { game: Game; station: Station; hasFinal: boolean }) {
  const ss = game.stopStates[stopKey(currentStop(game)!)];
  const youngest = youngestGroup(game.team.members.map((m) => m.age));
  const tasks = useMemo(() => tasksFor(station, youngest), [station, youngest]);
  const quiet = station.mode === 'quiet';
  const doneCount = tasks.filter((t) => ss.tasks[t.id]?.done).length;
  const allDone = doneCount === tasks.length;
  const current = tasks.find((t) => !ss.tasks[t.id]?.done);
  const pts = Object.values(ss.tasks).reduce((a, t) => a + t.points, 0) + ss.bonus;
  const [silence, setSilence] = useState(false);
  const fresh = ss.unlockedAt && Date.now() - ss.unlockedAt < 5000;
  const clue = CACHE_CLUES[station.id];
  const familyGame = quiet ? undefined : game.familyGames?.[station.id];
  const familyState = game.familyDone?.[station.id];
  const letters = game.cacheLetters ?? [];
  const letter = letters.find((l) => l.stationId === station.id)?.letter ?? LETTERS[letters.length % LETTERS.length];

  // Ankunft feiern (nur direkt nach dem Freischalten, nicht an Gedenkorten)
  useEffect(() => {
    if (!quiet && fresh) celebrateArrival();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station.id]);

  // Gesprächsstoff: über die ganze Tour ohne Wiederholung
  const tourTalk = useMemo(() => {
    const stationStops = game.stops.filter((s) => s.kind === 'station');
    const pools = stationStops.map((s) => talkPools(STATION_BY_ID.get(s.id)!));
    const i = stationStops.findIndex((s) => s.id === station.id);
    return talksForTour(pools, game.config.seed, youngest)[i];
  }, [game.stops, game.config.seed, youngest, station.id]);

  const lilliText = quiet
    ? 'Hier sind wir leise. Lasst uns gemeinsam einen Moment innehalten.'
    : allDone
      ? 'Super gemacht!'
      : ss.bonus
        ? 'Ganz ohne Hilfe gefunden – das gibt einen Bonus!'
        : 'Juhu, gefunden! Schaut euch genau um …';

  return (
    <div className={`station${quiet ? ' quiet' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {quiet ? (
        <div className="quiet-head fade" data-testid="arrived">
          <svg width="28" height="34" viewBox="0 0 28 34" aria-hidden="true">
            <path className="flame" d="M14 2 C18 8 19 11 19 13.5 A5 5 0 0 1 9 13.5 C9 11 10 8 14 2 Z" fill="#E8A33D" />
            <rect x="9" y="18" width="10" height="15" rx="2" fill="#D9D6CF" />
          </svg>
          <div>
            <div className="caption" style={{ color: 'var(--quiet-2)' }}>
              Ein Ort zum Erinnern · keine Punkte
            </div>
            <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.15 }}>{station.title}</h1>
          </div>
        </div>
      ) : (
        <div className="celebrate" data-testid="arrived">
          <div className="check-badge">
            <div className="burst" />
            <div className="disc">
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </div>
          </div>
          <div className="caption rise">Gefunden!</div>
          <h1 className="large-title rise">{station.title}</h1>
          {ss.bonus > 0 && <span className="chip teal rise">+{ss.bonus} Bonus · ohne Hilfe gefunden</span>}
        </div>
      )}

      <div className={quiet ? 'fade' : 'rise'}>
        <Gallery ids={station.images} alt={station.title} />
      </div>

      {quiet && (
        <LilliSays mood="quiet" variant="quiet">
          {lilliText}
        </LilliSays>
      )}

      {quiet ? (
        <>
          <div className="card fade">
            <p style={{ fontSize: 16, lineHeight: 1.55 }}>{station.snack}</p>
            <div style={{ marginTop: 8 }}>
              <ReadAloud text={station.snack} />
            </div>
          </div>
          {tasks
            .filter((t) => ss.tasks[t.id]?.done)
            .map((t) => (
              <TaskCard key={t.id} task={t} state={ss.tasks[t.id]} quiet index={tasks.indexOf(t)} total={tasks.length} />
            ))}
          {current && <TaskCard key={current.id} task={current} state={ss.tasks[current.id]} quiet index={tasks.indexOf(current)} total={tasks.length} />}
          {allDone && (
            <div className="card fade" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {silence && <Breath />}
              <button type="button" className="btn" style={{ background: '#E3E1DC' }} onClick={() => { play('soft'); setSilence(!silence); }}>
                {silence ? 'Moment der Stille beenden' : 'Einen Moment der Stille'}
              </button>
            </div>
          )}
          {allDone && <TalkCard pools={['erinnern']} seed={game.config.seed + game.index} youngest={youngest} title="Zum Nachdenken" quiet initial={tourTalk} />}
          {allDone && (
            <button
              type="button"
              className="btn big dark"
              onClick={() => {
                play('soft');
                nextStop();
              }}
            >
              Leise weitergehen
            </button>
          )}
        </>
      ) : (
        <StationSteps
          game={game}
          station={station}
          tasks={tasks}
          hasFinal={hasFinal}
          clue={clue}
          letter={letter}
          talk={tourTalk}
          youngest={youngest}
          familyGame={familyGame}
          familyState={familyState}
          pts={pts}
        />
      )}

      {!quiet && allDone && (!familyGame || familyState) && <NearbyCaches center={station.coords} />}
      <ReportButton station={station} />
      <details className="sources">
        <summary>Quellen</summary>
        <ul>
          {station.sources.map((s) => (
            <li key={s}>
              <a href={s} target="_blank" rel="noreferrer">
                {decodeURIComponent(s.replace(/^https?:\/\//, ''))}
              </a>
            </li>
          ))}
          {station.attribution && <li>{station.attribution}</li>}
        </ul>
      </details>
    </div>
  );
}

type Step = { id: string; label: string; kind: 'task' | 'info' | 'talk' | 'family'; task?: Task };

/** Normale Station: eins nach dem anderen (Rätsel, Info, Gespräch, Familien-Moment) statt einer langen Liste */
function StationSteps({
  game,
  station,
  tasks,
  hasFinal,
  clue,
  letter,
  talk,
  youngest,
  familyGame,
  familyState,
  pts,
}: {
  game: Game;
  station: Station;
  tasks: Task[];
  hasFinal: boolean;
  clue?: { value: number; label: string };
  letter: string;
  talk: ReturnType<typeof talksForTour>[number];
  youngest: AgeGroup;
  familyGame?: string;
  familyState?: 'done' | 'skipped';
  pts: number;
}) {
  const ss = game.stopStates[stopKey(currentStop(game)!)];
  const steps: Step[] = [
    ...tasks.map((t, i): Step => ({ id: t.id, label: tasks.length > 1 ? `Rätsel ${i + 1}` : 'Rätsel', kind: 'task', task: t })),
    { id: 'info', label: 'Info', kind: 'info' },
    { id: 'talk', label: 'Reden', kind: 'talk' },
    ...(familyGame ? [{ id: 'family', label: 'Familie', kind: 'family' } as Step] : []),
  ];
  const firstOpen = tasks.findIndex((t) => !ss.tasks[t.id]?.done);
  const [at, setAt] = useState(firstOpen >= 0 ? firstOpen : tasks.length);
  const [reached, setReached] = useState(at);
  // Richtung für den Übergang: weiter = von rechts, zurück = von links
  const [slide, setSlide] = useState<'next' | 'prev'>('next');
  const step = steps[Math.min(at, steps.length - 1)];
  const isLast = at >= steps.length - 1;
  const stepDone = (st: Step) => (st.kind === 'task' ? !!ss.tasks[st.id]?.done : st.kind === 'family' ? !!familyState : steps.indexOf(st) < reached);
  const canGo = stepDone(step) || step.kind === 'info' || step.kind === 'talk';
  const go = (i: number) => {
    play('tap');
    setSlide(i < at ? 'prev' : 'next');
    setAt(i);
    setReached((r) => Math.max(r, i));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <>
      <div className="step-pills" role="tablist" aria-label="Schritte an dieser Station">
        {steps.map((st, i) => (
          <button
            key={st.id}
            type="button"
            role="tab"
            aria-selected={i === at}
            className={`step-pill${i === at ? ' on' : ''}${stepDone(st) && i !== at ? ' done' : ''}`}
            disabled={i > reached}
            onClick={() => go(i)}
          >
            {stepDone(st) && i !== at ? '✓ ' : ''}
            {st.label}
          </button>
        ))}
      </div>

      <div key={step.id} className={`step-body slide-${slide}`}>
        {step.kind === 'task' && step.task && (
          <TaskCard task={step.task} state={ss.tasks[step.task.id]} quiet={false} index={tasks.indexOf(step.task)} total={tasks.length} />
        )}
        {step.kind === 'info' && (
          <>
            {clue && hasFinal && (
              <div className="cache-clue" data-testid="cache-clue">
                <div className="letter-tile">{letter}</div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>
                    Notizbuch: {letter} = {clue.value}
                  </div>
                  <div className="muted" style={{ fontSize: 13 }}>
                    {clue.label}
                  </div>
                </div>
              </div>
            )}
            <section className="card snack">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <h3>Wusstet ihr?</h3>
                <ReadAloud text={station.snack + (station.kidsFact ? ' ' + station.kidsFact : '')} />
              </div>
              <p>{station.snack}</p>
              {station.kidsFact && <p className="kids-fact">{station.kidsFact}</p>}
            </section>
            {station.tafel && <TafelCard text={station.tafel} />}
          </>
        )}
        {step.kind === 'talk' && <TalkCard pools={talkPools(station)} seed={game.config.seed + game.index} youngest={youngest} initial={STATION_TALK[station.id] ?? talk} />}
        {step.kind === 'family' && familyGame && <FamilyGameCard stationId={station.id} gameId={familyGame} state={familyState} />}
      </div>

      <div className="step-bar">
        {isLast && canGo ? (
          <>
            {pts > 0 && (
              <p className="caption" style={{ textAlign: 'center' }}>
                Punkte an dieser Station: {pts}
              </p>
            )}
            <button
              type="button"
              className="btn big primary"
              onClick={() => {
                play('unlock');
                nextStop();
              }}
            >
              {game.index + 1 < game.stops.length ? 'Weiter zum nächsten Ziel' : 'Tour abschließen'}
              <Icon name="next" size={18} color="#fff" width={2.6} />
            </button>
          </>
        ) : (
          <button type="button" className="btn big primary" data-testid="step-next" disabled={!canGo} onClick={() => go(at + 1)}>
            {canGo ? `Weiter: ${steps[at + 1]?.label}` : step.kind === 'family' ? 'Erst spielen oder überspringen' : 'Erst das Rätsel lösen'}
          </button>
        )}
      </div>
    </>
  );
}


function PauseView({ game, poi }: { game: Game; poi: Poi }) {
  const pos = usePosition();
  const dist = pos.coords ? distance(pos.coords, poi.coords) : null;
  const arrived = dist !== null && dist < 60;
  useEffect(() => {
    if (!arrived) return;
    play('yip');
    celebratePause(document.querySelector('.pause-hero .emoji'));
  }, [arrived]);
  return (
    <div className="pause" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="pause-hero">
        <span className="emoji" aria-hidden="true">
          {POI_EMOJI[poi.kind]}
        </span>
        <h1 className="large-title">Pausenzeit!</h1>
        <p className="muted">Zeit zum Toben, Eis essen und Kräfte sammeln.</p>
      </div>
      <div className="card rise">
        <div className="caption">Nächster Halt</div>
        <div style={{ fontSize: 18, fontWeight: 700 }}>{poi.title}</div>
        {poi.note && <p className="muted">{poi.note}</p>}
        {dist !== null && (
          <p style={{ fontSize: 28, fontWeight: 800, marginTop: 6 }} className="dist">
            {arrived ? 'Ihr seid da!' : formatDistance(dist)}
          </p>
        )}
      </div>
      <div className="rise">
        <MapView
          markers={[{ id: poi.id, coords: poi.coords, emoji: POI_EMOJI[poi.kind], active: true }]}
          me={pos.coords}
          accuracy={pos.accuracy}
          fit={pos.coords && dist !== null && dist < 4000 ? [pos.coords, poi.coords] : [poi.coords]}
          onMapClick={pos.simulated ? setSimulatedPosition : undefined}
          height={260}
        />
      </div>
      {!arrived && <WayRiddle game={game} points={[game.config.start, ...game.stops.map(stopCoords)]} targetLabel="Der Pausenort" />}
      {arrived && <TalkCard pools={['pause']} seed={game.config.seed + game.index} youngest={youngestGroup(game.team.members.map((m) => m.age))} title="Pausen-Frage" />}
      <button type="button" className="btn big primary" onClick={() => { play('unlock'); nextStop(false); }}>
        {arrived ? 'Pause beendet – weiter' : 'Pause überspringen'}
      </button>
      {game.config.nav === 'adventure' && <p className="muted">Pausen sind immer auf der Karte zu sehen und kosten keine Punkte.</p>}
    </div>
  );
}

const WAYPOINT_RADIUS = 35;

/** Hängt an dieser Station eine blaue Denkmaltafel? Dann ihren Text zeigen. */
function TafelCard({ text }: { text: string }) {
  return (
    <section className="card snack tafel-card" data-testid="tafel-card">
      <h3>Von der blauen Tafel</h3>
      <p className="tafel-text">„{text}“</p>
      <small className="muted">{DENKMAL_SOURCE}</small>
    </section>
  );
}

/** Nur für Eltern: Ort des Schatzes, um dort vorab eine Überraschung zu verstecken */
function ParentTreasure({ game, onClose }: { game: Game; onClose: () => void }) {
  const fin = game.stops.find((s) => s.kind === 'final');
  const poi = fin ? resolveStop(fin).poi : undefined;
  if (!poi) return null;
  const left = game.stops.slice(game.index).filter((s) => s.kind === 'station').length;
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Schatz-Ort für Eltern" {...backdropClose(onClose)}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} data-testid="parent-view">
        <div className="grabber" />
        <h3>💎 Hier liegt der Schatz</h3>
        <p>
          <strong>{poi.title}</strong>
          <br />
          <span className="muted">{formatDegMin(poi.coords)}</span>
        </p>
        <MapView markers={[{ id: poi.id, coords: poi.coords, emoji: '💎', active: true }]} fit={[poi.coords]} height={220} />
        <p className="muted" style={{ fontSize: 14 }}>
          Noch {left} {left === 1 ? 'Station' : 'Stationen'} bis zum Finale. Tipp: Versteckt die Überraschung in Sichtweite, nicht in Gebüsch oder an Spielgeräten, und nehmt sie mit, falls ihr nicht mehr hinkommt.
        </p>
        <button type="button" className="btn big primary" onClick={onClose}>
          Fertig
        </button>
      </div>
    </div>
  );
}

/** Tour als Code (für Einladungs- und Ergebnis-Links) */
export function tourCodeOf(game: Game): string {
  const stops: RouteStop[] = game.stops.flatMap((s): RouteStop[] => {
    const r = resolveStop(s);
    if (s.kind === 'station' && r.station) return [{ kind: 'station', station: r.station }];
    if (s.kind !== 'station' && r.poi) return [{ kind: s.kind, poi: r.poi }];
    return [];
  });
  const c = game.config;
  return encodeTour({ d: c.districts, m: c.minutes, s: c.startLabel, c: c.start, stops, n: c.nav, sd: c.seed, t: c.theme ?? 'mix', ml: c.maxLeg ?? 500 });
}

/** Teilen; ohne Teilen-Menü landet der Link in der Zwischenablage (mit kurzer Bestätigung) */
async function shareWithToast(url: string, text: string) {
  if ((await shareLink(url, text)) === 'copied') alertToast('Link kopiert – jetzt z. B. in WhatsApp einfügen.');
}

/** Laufende Tour als Einladungs-Link teilen (gleiche Stationen, gleiche Reihenfolge) */
export async function shareGame(game: Game) {
  await shareWithToast(tourLink(tourCodeOf(game)), `Wir haben die Schatzsuche „${game.team.name}“ gespielt – schafft ihr mehr als ${game.points} Punkte?`);
}

/** Eigenes Ergebnis dieser Tour (für den Team-Vergleich) */
export function ownResult(game: Game): TeamResult {
  const stationStops = game.stops.filter((s) => s.kind === 'station');
  const stats = tourStats(game, 0.6);
  return {
    fp: tourFingerprint(game.stops),
    team: game.team.name,
    avatar: game.team.avatar,
    points: game.points,
    stations: finishedStations(game).length,
    total: stationStops.length,
    meters: Math.round(stats.meters),
    ms: Math.round(stats.ms),
    treasure: !!game.final?.found,
    at: game.finishedAt ?? Date.now(),
    mine: true,
  };
}

/** Ergebnis + Tour als Link: andere Familien spielen dieselbe Tour und schicken ihr Ergebnis zurück */
export async function shareResult(game: Game) {
  const r = ownResult(game);
  await shareWithToast(resultLink(encodeResult(r, tourCodeOf(game))), `${game.team.avatar} ${game.team.name}: ${r.points} Punkte bei der Schnitzeljagd! Schafft ihr dieselbe Tour besser?`);
}

/** Kleine Bestätigung ohne eigenen Zustand */
function alertToast(text: string) {
  const el = document.createElement('div');
  el.className = 'mini-toast';
  el.setAttribute('role', 'status');
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/** Themen-Pools für den Gesprächsstoff einer Station */
function talkPools(s: Station): TalkPool[] {
  return s.mode === 'quiet' ? ['erinnern'] : (s.categories.filter((c) => c !== 'erinnern') as TalkPool[]);
}

function WaypointView({ game, poi }: { game: Game; poi: Poi }) {
  const pos = usePosition();
  const dist = pos.coords ? distance(pos.coords, poi.coords) : null;
  const [arrived, setArrived] = useState(false);
  const n = game.index;
  const walkGame = WALK_GAMES[(n + game.config.seed) % WALK_GAMES.length];
  // nächste Station (für die Vorschau)
  const nextStation = game.stops.slice(game.index + 1).find((s) => s.kind === 'station');
  const ahead = game.stops.slice(game.index + 1, game.stops.indexOf(nextStation!)).filter((s) => s.kind === 'waypoint').length;
  const nextTitle = nextStation ? STATION_BY_ID.get(nextStation.id)?.teaser : undefined;
  const tree = useNearestTree(poi.coords);
  const cards = extraCards(poi, tree);
  const extras = cards.length > 0;

  useEffect(() => {
    if (!arrived && dist !== null && isWithinUnlock(dist, WAYPOINT_RADIUS, pos.accuracy)) {
      setArrived(true);
      play('unlock');
      celebrateWaypoint(document.querySelector('.compass-wrap, .waypoint'), WAYPOINT_POINTS);
    }
  }, [dist, pos.accuracy, arrived]);
  // Ohne Extras geht es automatisch weiter; mit Extras (Kunst, Baum, Denkmal …) entscheidet ihr selbst
  useEffect(() => {
    if (!arrived || extras) return;
    const t = setTimeout(() => reachWaypoint(true), 1600);
    return () => clearTimeout(t);
  }, [arrived, extras]);

  const brg = pos.coords ? bearing(pos.coords, poi.coords) : 0;
  return (
    <div className="waypoint" data-testid="waypoint" data-state={arrived ? 'arrived' : undefined}>
      {arrived ? (
        <div className="waypoint-done pop">
          <Lilli size={110} mood="excited" />
          <h1 className="large-title">Zwischenziel geschafft!</h1>
          <span className="points-pill">+{WAYPOINT_POINTS}</span>
          {extras && (
            <>
              <WaypointExtras cards={cards} />
              <button type="button" className="btn big primary" data-testid="waypoint-next" onClick={() => { play('tap'); reachWaypoint(true); }}>
                Weiter
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="card waypoint-head rise">
            <span className="wp-flag" aria-hidden="true">
              {POI_EMOJI[poi.kind]}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="caption">{POI_CAPTION[poi.kind] ?? 'Lauft zum Zwischenziel'}</div>
              <strong>{poi.title}</strong>
              {nextTitle && (
                <small className="muted">
                  {ahead > 0 ? `Noch ${ahead + 1} Zwischenziele` : 'Danach wartet die nächste Station'}
                </small>
              )}
            </div>
          </div>
          <WayRiddle game={game} points={[game.config.start, ...game.stops.map(stopCoords)]} targetLabel="Das Zwischenziel" />
          {dist !== null && <Compass dist={dist} brg={brg} heading={pos.heading} />}
          <div className="rise">
            <MapView
              markers={[{ id: poi.id, coords: poi.coords, emoji: POI_EMOJI[poi.kind], active: true }]}
              me={pos.coords}
              accuracy={pos.accuracy}
              fit={pos.coords && dist !== null && dist < 1500 ? [pos.coords, poi.coords] : [poi.coords]}
              onMapClick={pos.simulated ? setSimulatedPosition : undefined}
              height={200}
            />
          </div>
          {n % 2 === 0 ? (
            <div className="card walk-game rise">
              <div className="caption">Spiel für unterwegs</div>
              <p>{walkGame}</p>
            </div>
          ) : (
            <TalkCard pools={['weg']} seed={game.config.seed + n} youngest={youngestGroup(game.team.members.map((m) => m.age))} />
          )}
          <button type="button" className="btn ghost small" style={{ alignSelf: 'center' }} onClick={() => { play('tap'); reachWaypoint(false); }}>
            Zwischenziel auslassen
          </button>
        </>
      )}
    </div>
  );
}

function SimPanel({ target, radius }: { target: LatLng; radius: number }) {
  const offset = (m: number): LatLng => [target[0] - m / 111320, target[1]];
  return (
    <div className="sim-panel" data-testid="sim-panel">
      <strong>Testmodus</strong>
      <button type="button" className="btn" data-testid="sim-near" onClick={() => setSimulatedPosition(offset(radius * 3 + 150))}>
        {Math.round(radius * 3 + 150)} m davor
      </button>
      <button type="button" className="btn" data-testid="sim-jump" onClick={() => setSimulatedPosition(offset(radius * 0.4))}>
        Zum Ziel springen
      </button>
      <small>Tippen auf die Karte setzt den Standort.</small>
    </div>
  );
}
