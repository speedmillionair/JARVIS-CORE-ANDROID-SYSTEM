import type { AssistantRuntimeStatus } from '../../server/types.ts';

interface JarvisOrbProps {
  status: AssistantRuntimeStatus;
  statusLabel: string;
  compact?: boolean;
}

const WAVE_BARS = [
  0.34, 0.56, 0.78, 0.45, 0.92, 0.65, 0.38, 0.84, 0.96, 0.52, 0.74, 0.42,
  0.88, 0.63, 0.36, 0.79, 0.95, 0.51, 0.68, 0.44, 0.82, 0.58, 0.41, 0.32,
];

export function JarvisOrb({ status, statusLabel, compact = false }: JarvisOrbProps) {
  const isBusy =
    status === 'thinking' || status === 'researching' || status === 'executing';

  const ringStroke =
    status === 'awaiting_approval'
      ? '#F59E0B'
      : status === 'error'
        ? '#EF4444'
        : '#22D3EE';

  const secondaryStroke =
    status === 'awaiting_approval'
      ? '#D97706'
      : status === 'error'
        ? '#DC2626'
        : '#0EA5E9';

  const bars = compact ? WAVE_BARS.slice(0, 12) : WAVE_BARS;

  return (
    <div
      className={`flex items-center max-w-full min-w-0 overflow-hidden ${
        compact ? 'gap-2.5 py-0.5' : 'flex-col justify-center gap-3 py-3'
      }`}
    >
      <div
        className={`relative flex items-center justify-center shrink-0 ${
          compact ? 'w-9 h-9 sm:w-11 sm:h-11' : 'w-24 h-24 sm:w-32 sm:h-32'
        }`}
        aria-hidden="true"
      >
        {/* Subtle radial glow constrained cleanly inside container */}
        <div
          className="absolute inset-1.5 rounded-full blur-lg opacity-35 transition-opacity duration-300"
          style={{
            background: `radial-gradient(circle, ${ringStroke} 0%, transparent 70%)`,
          }}
        />

        {/* Concentric J.A.R.V.I.S. vector rings */}
        <svg viewBox="0 0 140 140" className="w-full h-full">
          <g className="origin-center orb-ring-cw" style={{ animationDuration: isBusy ? '5s' : '18s' }}>
            <circle
              cx="70"
              cy="70"
              r="60"
              fill="none"
              stroke={ringStroke}
              strokeOpacity="0.32"
              strokeWidth="1.2"
              strokeDasharray="18 8 4 8"
            />
          </g>
          <g className="origin-center orb-ring-ccw" style={{ animationDuration: isBusy ? '3.8s' : '12s' }}>
            <circle
              cx="70"
              cy="70"
              r="48"
              fill="none"
              stroke={secondaryStroke}
              strokeOpacity="0.58"
              strokeWidth="1.8"
              strokeDasharray="34 14 10 10"
            />
          </g>
          <circle
            cx="70"
            cy="70"
            r="35"
            fill="none"
            stroke={ringStroke}
            strokeOpacity="0.24"
            strokeWidth="1"
          />
          <g className="origin-center orb-core-pulse" style={{ animationDuration: isBusy ? '1.2s' : '3.2s' }}>
            <circle
              cx="70"
              cy="70"
              r="22"
              fill={secondaryStroke}
              fillOpacity={isBusy ? '0.28' : '0.16'}
              stroke={ringStroke}
              strokeWidth="1.5"
            />
            <circle cx="70" cy="70" r="8" fill={ringStroke} fillOpacity="0.9" />
          </g>
        </svg>
      </div>

      <div className={`flex flex-col ${compact ? 'items-start' : 'items-center'} gap-1 min-w-0`}>
        {/* Live Audio / Processing Waveform Visualization */}
        <div
          className={`flex items-center gap-[2.5px] ${compact ? 'h-4 hidden sm:flex' : 'h-7'}`}
          role="img"
          aria-label={statusLabel}
        >
          {bars.map((baseHeight, idx) => {
            const activeScale = isBusy
              ? 0.38 + ((idx % 4) * 0.16 + baseHeight * 0.4)
              : 0.22 + baseHeight * 0.25;
            return (
              <span
                key={idx}
                className="w-[2.5px] rounded-full transition-transform duration-300"
                style={{
                  height: compact ? '16px' : '24px',
                  backgroundColor: ringStroke,
                  opacity: isBusy ? 0.88 : 0.42,
                  transform: `scaleY(${activeScale})`,
                  transitionDelay: `${(idx % 6) * 30}ms`,
                }}
              />
            );
          })}
        </div>

        {/* Real Assistant Runtime Status Label */}
        <div className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-[#9CB0C9] min-w-0 max-w-full">
          <span
            className="font-mono-tabular uppercase text-[11px] truncate max-w-full"
            style={{ color: ringStroke }}
          >
            {statusLabel}
          </span>
        </div>
      </div>
    </div>
  );
}
