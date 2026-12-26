'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ARROWS, BOWS, EYE_HEIGHT, RINGS, TARGET_RADIUS, findArrow, findBow, flight, swayAt,
} from '@beta-gamer/archery';
import type { Scene, ShotInput } from '@beta-gamer/archery';
import type { ClientState } from '../_lib/machine';
import { isMyTurn, myIndex, nameOf, windWords } from '../_lib/machine';
import { FACE, FACE_RADIUS_SVG, anglesToSpot, fromSvg, pathAt, sideScale, toSvg } from '../_lib/geometry';

const RAD = Math.PI / 180;
/** How long the string takes to reach full draw. The player may release earlier for a weaker shot. */
export const DRAW_MS = 1500;
const BAND = ['#e8c547', '#e8c547', '#e8c547', '#d1493f', '#d1493f', '#2f7fc1', '#2f7fc1', '#222', '#222', '#f2f2f2', '#f2f2f2'];

/** Re-renders on every animation frame while `active`. */
function useFrame(active: boolean): number {
  const [t, setT] = useState(() => performance.now());
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const loop = () => { setT(performance.now()); id = requestAnimationFrame(loop); };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
  return t;
}

/** Progress of the last shot's animation: ms since it started, restarted for each new shot. */
function useShotClock(seq: number | undefined, durationMs: number): { elapsed: number; done: boolean } {
  const startRef = useRef<{ seq: number | undefined; at: number }>({ seq: undefined, at: 0 });
  if (startRef.current.seq !== seq) startRef.current = { seq, at: typeof performance !== 'undefined' ? performance.now() : 0 };
  const running = seq !== undefined && performance.now() - startRef.current.at < durationMs + 50;
  const now = useFrame(running);
  const elapsed = seq === undefined ? 0 : Math.min(durationMs, Math.max(0, now - startRef.current.at));
  return { elapsed, done: seq === undefined || elapsed >= durationMs };
}

export function Wind({ scene }: { scene: Scene }) {
  // Arrow length is proportional to the real speed (about 10 px per m/s), so a breeze looks like a breeze.
  const len = Math.max(4, scene.windSpeed * 10);
  const a = scene.windDirDeg * RAD;
  const cx = 40, cy = 40;
  const x2 = cx + Math.sin(a) * len, y2 = cy - Math.cos(a) * len;
  const x1 = cx - Math.sin(a) * len * 0.0, y1 = cy - Math.cos(a) * len * 0.0;
  return (
    <div className="arc-wind" aria-label={`Wind: ${windWords(scene.windSpeed, scene.windDirDeg)}`}>
      <svg width="80" height="80" viewBox="0 0 80 80" role="img" aria-hidden="true">
        <circle cx="40" cy="40" r="36" fill="none" stroke="var(--line)" />
        <text x="40" y="11" fontSize="9" textAnchor="middle" fill="var(--muted)">target</text>
        <text x="40" y="77" fontSize="9" textAnchor="middle" fill="var(--muted)">you</text>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--blue)" strokeWidth="3" strokeLinecap="round" />
        <circle cx={x2} cy={y2} r="4" fill="var(--blue)" />
      </svg>
      <div>
        <div className="arc-timer">{scene.windSpeed.toFixed(1)} m/s</div>
        <div className="arc-sub" style={{ color: 'var(--muted)', fontSize: '0.85rem' }}>{windWords(scene.windSpeed, scene.windDirDeg).replace(/^[\d.]+ m\/s, /, '')}</div>
        <div className="arc-help">Shared by both archers this end.</div>
      </div>
    </div>
  );
}

function Face({ state, scene, spot, reticle, landing, assist, canAim, onAim }: {
  state: ClientState; scene: Scene; spot: { dx: number; dy: number }; reticle: { dx: number; dy: number } | null;
  landing: { dx: number; dy: number } | null; assist: { dx: number; dy: number } | null; canAim: boolean;
  onAim: (dx: number, dy: number) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = ref.current!.getBoundingClientRect();
    const p = fromSvg(((e.clientX - r.left) / r.width) * 800, ((e.clientY - r.top) / r.height) * 800);
    onAim(Math.max(FACE.x0 + 0.1, Math.min(FACE.x1 - 0.1, p.dx)), Math.max(FACE.y0 + 0.1, Math.min(FACE.y1 - 0.1, p.dy)));
  };
  const c = toSvg(0, 0), s = toSvg(spot.dx, spot.dy);
  const ret = reticle ? toSvg(reticle.dx, reticle.dy) : null;
  const as = assist ? toSvg(assist.dx, assist.dy) : null;
  const land = landing ? toSvg(landing.dx, landing.dy) : null;
  const ground = toSvg(0, -scene.targetHeight);
  return (
    <svg
      ref={ref} className="arc-svg" data-aim={canAim} viewBox="0 0 800 800" role="img"
      aria-label="Target face. Tap or drag to aim."
      onPointerDown={(e) => { if (canAim) { (e.target as Element).setPointerCapture?.(e.pointerId); at(e); } }}
      onPointerMove={(e) => { if (canAim && e.buttons) at(e); }}
    >
      <line x1="0" x2="800" y1={ground.y} y2={ground.y} stroke="var(--line)" strokeWidth="3" />
      {[...RINGS].reverse().map((r, i) => {
        const idx = RINGS.length - 1 - i;
        return <circle key={r.label} cx={c.x} cy={c.y} r={r.radiusNorm * FACE_RADIUS_SVG} fill={BAND[idx]} stroke="#0006" strokeWidth="1" />;
      })}
      {as ? <g opacity="0.85"><circle cx={as.x} cy={as.y} r="9" fill="none" stroke="var(--blue)" strokeWidth="3" strokeDasharray="4 3" /><text x={as.x + 14} y={as.y + 4} fontSize="16" fill="var(--blue)">still-air landing</text></g> : null}
      <g stroke="var(--ink)" strokeWidth="2" fill="none" opacity="0.5"><circle cx={s.x} cy={s.y} r="14" /><line x1={s.x - 22} x2={s.x + 22} y1={s.y} y2={s.y} /><line x1={s.x} x2={s.x} y1={s.y - 22} y2={s.y + 22} /></g>
      {ret ? <g stroke="var(--err-ink)" strokeWidth="3" fill="none"><circle cx={ret.x} cy={ret.y} r="9" /><line x1={ret.x - 16} x2={ret.x + 16} y1={ret.y} y2={ret.y} /><line x1={ret.x} x2={ret.x} y1={ret.y - 16} y2={ret.y + 16} /></g> : null}
      {land ? <g><circle cx={land.x} cy={land.y} r="8" fill="var(--ink)" stroke="#fff" strokeWidth="3" /></g> : null}
      <text x="12" y="788" fontSize="15" fill="var(--muted)">{state.match ? `${scene.distance.toFixed(1)} m` : ''}</text>
    </svg>
  );
}

function Side({ scene, path, upTo, impactY }: { scene: Scene; path: number[][]; upTo: number | null; impactY: number | null }) {
  const sc = sideScale(scene);
  const gy = sc.y(0);
  const pts = (() => {
    if (!path.length) return [] as number[][];
    if (upTo === null) return path;
    const cur = pathAt(path, upTo);
    return [...path.filter((p) => p[0]! <= upTo), [upTo, cur.x, cur.y, cur.z]];
  })();
  const d = pts.map((p) => `${sc.x(p[3]!).toFixed(1)},${sc.y(p[2]!).toFixed(1)}`).join(' ');
  const tx = sc.x(scene.distance);
  return (
    <svg className="arc-svg" viewBox="0 0 800 260" role="img" aria-label="Side view of the flight">
      <line x1="0" x2="800" y1={gy} y2={gy} stroke="var(--line)" strokeWidth="3" />
      <line x1={sc.x(0)} x2={sc.x(0)} y1={gy} y2={sc.y(EYE_HEIGHT)} stroke="var(--ink)" strokeWidth="5" strokeLinecap="round" />
      <circle cx={sc.x(0)} cy={sc.y(EYE_HEIGHT) - 6} r="7" fill="var(--ink)" />
      <line x1={tx} x2={tx} y1={gy} y2={sc.y(scene.targetHeight - TARGET_RADIUS)} stroke="var(--muted)" strokeWidth="3" />
      <line x1={tx} x2={tx} y1={sc.y(scene.targetHeight - TARGET_RADIUS)} y2={sc.y(scene.targetHeight + TARGET_RADIUS)} stroke="#d1493f" strokeWidth="9" strokeLinecap="round" />
      {pts.length > 1 ? <polyline points={d} fill="none" stroke="var(--blue)" strokeWidth="3" /> : null}
      {pts.length > 0 ? <circle cx={sc.x(pts[pts.length - 1]![3]!)} cy={sc.y(pts[pts.length - 1]![2]!)} r="5" fill="var(--ink)" /> : null}
      <text x="12" y="20" fontSize="14" fill="var(--muted)">side view, drawn to scale up to 8 m high</text>
      {impactY !== null ? <text x="788" y="20" fontSize="14" textAnchor="end" fill="var(--muted)">{impactY}</text> : null}
    </svg>
  );
}

function Rack({ title, items, picked, disabled, onPick }: {
  title: string; items: { id: string; x: number; y: number; label: string }[]; picked: string | null; disabled: boolean; onPick: (id: string) => void;
}) {
  return (
    <div>
      <div className="arc-label">{title}</div>
      <div className="arc-rack">
        {items.map((it) => (
          <button key={it.id} type="button" className="arc-item" aria-pressed={picked === it.id} disabled={disabled}
            style={{ left: `${12 + it.x * 76}%`, top: `${18 + it.y * 64}%` }} onClick={() => onPick(it.id)}>{it.label}</button>
        ))}
      </div>
    </div>
  );
}

/** The range: target face, side view, wind, equipment racks, draw button. Sends only inputs through `onShoot`. */
export function Range({ state, now, onReady, onShoot }: { state: ClientState; now: number; onReady: () => void; onShoot: (i: ShotInput) => void }) {
  const m = state.match!;
  const scene = m.scene;
  const me = myIndex(state);
  const myTurn = isMyTurn(state);
  const aiming = m.phase === 'aiming' && myTurn;

  const [bowId, setBowId] = useState<string | null>(null);
  const [arrowId, setArrowId] = useState<string | null>(null);
  const [spot, setSpot] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 1.5 });
  const [assistOn, setAssistOn] = useState(true);
  const [drawAt, setDrawAt] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const drawRef = useRef<number | null>(null);

  // New end: the pickups moved, so the choice is made again. (No fixed winning setup to memorise.)
  useEffect(() => { setBowId(null); setArrowId(null); setDrawAt(null); drawRef.current = null; setMsg(null); }, [scene.seed]);
  useEffect(() => { if (!aiming) { setDrawAt(null); drawRef.current = null; } }, [aiming]);

  const bow = bowId ? findBow(bowId) : undefined;
  const arrow = arrowId ? findArrow(arrowId) : undefined;
  const ready = !!bow && !!arrow;

  const frame = useFrame(drawAt !== null);
  const elapsed = drawAt !== null ? Math.max(0, frame - drawAt) : 0;
  const draw = drawAt !== null ? Math.min(1, elapsed / DRAW_MS) : 0;
  const tired = elapsed > 2000;

  const base = anglesToSpot(scene, spot.dx, spot.dy);

  // live crosshair: where you point, plus the public hand sway at this moment
  const reticle = useMemo(() => {
    if (!bow || me < 0 || drawAt === null) return null;
    const s = swayAt(scene, me as 0 | 1, bow, Math.max(draw, 0.01), elapsed);
    return { dx: spot.dx + scene.distance * Math.tan(s.yawDeg * RAD), dy: spot.dy + scene.distance * Math.tan(s.pitchDeg * RAD) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bow, me, drawAt, draw, elapsed, scene, spot]);

  // where the arrow would land in still air, no sway (a sight mark)
  const assist = useMemo(() => {
    if (!assistOn || !bow || !arrow) return null;
    const still: Scene = { ...scene, wind: { x: 0, z: 0 }, windSpeed: 0 };
    const f = flight(still, arrow.drag, bow.maxSpeed * Math.sqrt(Math.max(0.2, draw || 1)), base.yawDeg, base.pitchDeg, false);
    return f.reached ? { dx: f.x - scene.targetX, dy: f.y - scene.targetHeight } : null;
  }, [assistOn, bow, arrow, scene, base.yawDeg, base.pitchDeg, draw]);

  const press = () => {
    if (!aiming || !ready || drawRef.current !== null) { if (aiming && !ready) setMsg('Pick a bow and an arrow first.'); return; }
    setMsg(null);
    const t = performance.now();
    drawRef.current = t;
    setDrawAt(t);
  };
  const release = () => {
    const t0 = drawRef.current;
    if (t0 === null) return;
    drawRef.current = null;
    setDrawAt(null);
    const el = Math.max(0, performance.now() - t0);
    const d = Math.min(1, el / DRAW_MS);
    if (d < m.config.minDraw) { setMsg('Not drawn far enough: hold the button longer.'); return; }
    if (!bowId || !arrowId) return;
    onShoot({ bowId, arrowId, yawDeg: base.yawDeg, pitchDeg: base.pitchDeg, draw: d, holdMs: Math.round(el) });
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.code === 'Space' && !e.repeat && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); press(); } };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') release(); };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  });

  // The last shot (either archer's): the server sends the path, both clients animate it.
  const shot = state.lastShot;
  const dur = shot ? Math.min(4000, Math.max(900, shot.result.flightMs * 2.5)) : 1;
  const clk = useShotClock(shot?.seq, dur);
  const tSec = shot ? (clk.elapsed / dur) * (shot.result.flightMs / 1000) : 0;
  const r = shot?.result;
  const landing = shot && clk.done && r && r.offsetX !== null && r.offsetY !== null ? { dx: r.offsetX, dy: r.offsetY } : null;

  const st = m.phase === 'awaiting_ready' ? { avail: m.phaseSince + m.config.minPauseMs, dead: m.phaseSince + m.config.readyTimeoutMs } : null;
  const shotLeft = m.phase === 'aiming' ? Math.max(0, Math.ceil((m.phaseSince + m.config.shotClockMs - now) / 1000)) : null;

  const text = (() => {
    if (m.phase === 'resolved') return 'Match over';
    const them = nameOf(state, m.players[m.turn]);
    if (m.phase === 'awaiting_ready') return myTurn ? 'Your turn: press Ready when you are' : `${them} is getting ready…`;
    return myTurn ? 'Your turn: aim, then hold to draw and release' : `${them} is aiming…`;
  })();

  return (
    <>
      <p className="arc-big" role="status">{text}</p>

      {st && myTurn ? (
        <section className="arc-card arc-center">
          <button type="button" className="arc-btn" data-variant="primary" onClick={onReady} disabled={now < st.avail}>
            {now < st.avail ? `Ready in ${Math.ceil((st.avail - now) / 1000)}…` : 'I’m ready'}
          </button>
          <p className="arc-help">If you wait too long, aiming starts anyway in <span className="arc-timer">{Math.max(0, Math.ceil((st.dead - now) / 1000))}</span> s.</p>
        </section>
      ) : null}
      {st && !myTurn ? <p className="arc-help" style={{ textAlign: 'center' }}>Waiting for them to press Ready.</p> : null}

      <section className="arc-card">
        <Wind scene={scene} />
        <Face state={state} scene={scene} spot={spot} reticle={reticle} landing={landing} assist={aiming && assist ? assist : null}
          canAim={aiming} onAim={(dx, dy) => setSpot({ dx, dy })} />
        <Side scene={scene} path={shot?.result.path ?? []} upTo={shot && !clk.done ? tSec : null} impactY={null} />
        {shot && clk.done && r ? (
          <p className="arc-big" role="status">
            {nameOf(state, shot.player)}{shot.auto ? ' (auto-shot)' : ''}: {r.outcome === 'hit' ? `${r.ring} — ${r.points} points`
              : r.outcome === 'low' ? `landed on the floor ${Math.max(0, scene.distance - r.impact.z).toFixed(0)} m short`
              : r.outcome === 'short' ? 'reached the target but under the face'
              : r.outcome === 'over' ? 'flew over the target' : 'missed wide'}
          </p>
        ) : null}
        {shot && clk.done && r ? (
          <p className="arc-help" style={{ textAlign: 'center' }}>
            Secret error this shot: {r.residualYawDeg.toFixed(2)}°, {r.residualPitchDeg.toFixed(2)}° · sway at release: {r.swayYawDeg.toFixed(2)}°, {r.swayPitchDeg.toFixed(2)}°
          </p>
        ) : null}
      </section>

      {aiming ? (
        <section className="arc-card">
          <div className="arc-two">
            <Rack title="Bow" disabled={false} picked={bowId} onPick={setBowId}
              items={scene.bowPickups.map((p) => ({ ...p, label: BOWS.find((b) => b.id === p.id)?.name ?? p.id }))} />
            <Rack title="Arrow" disabled={false} picked={arrowId} onPick={setArrowId}
              items={scene.arrowPickups.map((p) => ({ ...p, label: ARROWS.find((a) => a.id === p.id)?.name ?? p.id }))} />
          </div>
          <div className="arc-bar" data-tired={tired} aria-label="String draw"><i style={{ width: `${Math.round(draw * 100)}%` }} /></div>
          <button type="button" className="arc-draw" data-down={drawAt !== null} disabled={!ready}
            onPointerDown={(e) => { e.preventDefault(); (e.currentTarget as Element).setPointerCapture?.(e.pointerId); press(); }}
            onPointerUp={release} onPointerCancel={release}>
            {!ready ? 'Pick a bow and an arrow' : drawAt === null ? 'Hold to draw, release to shoot (or hold Space)' : tired ? 'Arm tiring — release!' : draw < 1 ? 'Drawing…' : 'Full draw — release when the red cross is on your mark'}
          </button>
          <div className="arc-hint">
            <label className="arc-check"><input type="checkbox" checked={assistOn} onChange={(e) => setAssistOn(e.target.checked)} /> Show still-air landing mark</label>
            <span>{shotLeft !== null ? <>Shot clock <span className="arc-timer">{shotLeft}</span> s</> : null}</span>
          </div>
          {msg ? <div className="arc-banner" data-tone="warn" role="status">{msg}</div> : null}
          <p className="arc-help">Tap or drag on the target to point the bow. The arrow falls and the wind pushes it, so aim off the face to compensate. Longer holds tire your arm and the red cross wobbles more.</p>
        </section>
      ) : null}
      {m.phase === 'aiming' && !myTurn && state.role === 'player' ? (
        <p className="arc-help" style={{ textAlign: 'center' }}>Shot clock <span className="arc-timer">{shotLeft}</span> s</p>
      ) : null}
    </>
  );
}
