import { Card, Chip } from '../components/ui';
import { PHASES, phaseStatus, STATUS_LABEL, STATUS_TONE } from '../roadmap';

export function Roadmap() {
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <span className="eyebrow">Development roadmap</span>
          <h1 style={{ marginTop: 8 }}>Roadmap</h1>
          <p>What is real today and what is not. A feature only shows “Available” after it has been built and tested. Everything else is labelled with its actual state.</p>
        </div>
      </div>
      <div className="row wrap">
        {(['AVAILABLE', 'IN_DEVELOPMENT', 'REQUIRES_SETUP', 'COMING', 'BLOCKED'] as const).map((s) => (
          <Chip key={s} tone={STATUS_TONE[s]} dot>
            {STATUS_LABEL[s]}
          </Chip>
        ))}
      </div>
      <div className="grid-2">
        {PHASES.map((p) => {
          const ps = phaseStatus(p.n);
          return (
            <Card key={p.n}>
              <div className="card-head">
                <h2>
                  <span className="faint">Phase {p.n}</span> · {p.title}
                </h2>
                <Chip tone={STATUS_TONE[ps]} dot>
                  {STATUS_LABEL[ps]}
                </Chip>
              </div>
              {p.features.map((f) => (
                <div key={f.name} className="list-row" style={{ alignItems: 'flex-start' }}>
                  <div className="grow">
                    <div>{f.name}</div>
                    {f.note && (
                      <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>
                        {f.note}
                      </div>
                    )}
                  </div>
                  <Chip tone={STATUS_TONE[f.status]}>{STATUS_LABEL[f.status]}</Chip>
                </div>
              ))}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
