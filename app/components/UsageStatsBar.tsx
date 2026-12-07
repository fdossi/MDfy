"use client";

import { formatCounterValue, type CounterSource } from "../lib/counter-service";

interface UsageStatsBarProps {
  visitors: number | null;
  filesConverted: number | null;
  source: CounterSource;
  bumpKey: number;
  compact?: boolean;
}

export function UsageStatsBar({
  visitors,
  filesConverted,
  source,
  bumpKey,
  compact = false,
}: UsageStatsBarProps) {
  return (
    <div
      className={`statsBar ${compact ? "statsBarCompact" : ""}`}
      role="status"
      aria-label="Estatísticas anônimas de uso do MDfy"
    >
      <div className="statItem">
        <span className="statLabel">Visitantes</span>
        <strong className="statValue" data-testid="counter-visitors">
          {visitors === null ? "—" : formatCounterValue(visitors)}
        </strong>
      </div>

      <span className="statDivider" aria-hidden="true" />

      <div className="statItem">
        <span className="statLabel">Arquivos convertidos</span>
        <strong
          key={bumpKey}
          className={`statValue ${bumpKey > 0 ? "statBump" : ""}`}
          data-testid="counter-files"
        >
          {filesConverted === null ? "—" : formatCounterValue(filesConverted)}
        </strong>
        {bumpKey > 0 && (
          <span key={`plus-${bumpKey}`} className="statPlusOne" aria-hidden="true">
            +1
          </span>
        )}
      </div>

      {source === "local" && visitors !== null && (
        <span
          className="statSourceTag"
          title="Contagem armazenada apenas neste dispositivo (offline ou bloqueador ativo)"
        >
          local
        </span>
      )}
    </div>
  );
}
