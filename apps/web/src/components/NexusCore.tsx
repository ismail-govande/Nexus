import { useId } from 'react';

/**
 * The NEXUS core: a compact, state-aware indicator. Every state maps to something that is really happening
 * (a streaming reply, a running agent task, a failed request, a missing connection). Nothing animates to
 * look busy: idle is a slow breath, and listening/speaking only animate when real audio levels are passed in.
 * Voice arrives in Phase 5, so today those two states are never entered by the app.
 */
export type CoreState = 'idle' | 'listening' | 'thinking' | 'working' | 'speaking' | 'error' | 'offline';

export const CORE_LABEL: Record<CoreState, string> = {
  idle: 'Idle',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Agent working',
  speaking: 'Speaking',
  error: 'Error',
  offline: 'Offline',
};

const TICKS = 28;

export function NexusCore({ state = 'idle', size = 56, levels }: { state?: CoreState; size?: number; levels?: number[] }) {
  const id = useId().replace(/:/g, '');
  const live = (state === 'listening' || state === 'speaking') && levels && levels.length > 0;
  return (
    <svg className={`core core-${state}`} width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={`NEXUS status: ${CORE_LABEL[state]}`}>
      <defs>
        <radialGradient id={`g${id}`} cx="38%" cy="32%" r="75%">
          <stop offset="0%" stopColor="#e8626c" />
          <stop offset="38%" stopColor="#b51f2a" />
          <stop offset="100%" stopColor="#2a0709" />
        </radialGradient>
      </defs>
      {/* outer hairline ring: always present, gives the core a fixed footprint */}
      <circle cx="50" cy="50" r="46" className="core-ring" />
      {/* state ring */}
      {state === 'thinking' && <circle cx="50" cy="50" r="46" className="core-arc core-spin-fast" strokeDasharray="70 220" />}
      {state === 'working' && <circle cx="50" cy="50" r="46" className="core-arc core-spin-slow" strokeDasharray="34 24" />}
      {state === 'error' && <circle cx="50" cy="50" r="46" className="core-arc core-error-ring" />}
      {state === 'offline' && <circle cx="50" cy="50" r="46" className="core-offline-ring" strokeDasharray="2 7" />}
      {/* real audio levels only */}
      {(state === 'listening' || state === 'speaking') && (
        <g className="core-levels">
          {Array.from({ length: TICKS }).map((_, i) => {
            const a = (i / TICKS) * Math.PI * 2;
            const v = live ? Math.max(0, Math.min(1, levels![i % levels!.length] ?? 0)) : 0;
            const r1 = 34;
            const r2 = 34 + 4 + v * 8;
            return <line key={i} x1={50 + Math.cos(a) * r1} y1={50 + Math.sin(a) * r1} x2={50 + Math.cos(a) * r2} y2={50 + Math.sin(a) * r2} />;
          })}
        </g>
      )}
      <circle cx="50" cy="50" r="31" className="core-mid" />
      <circle cx="50" cy="50" r="21" className="core-body" fill={`url(#g${id})`} />
      <ellipse cx="44" cy="43" rx="7" ry="4.5" className="core-shine" />
      {state === 'error' && (
        <text x="50" y="58" textAnchor="middle" className="core-glyph">
          !
        </text>
      )}
    </svg>
  );
}
