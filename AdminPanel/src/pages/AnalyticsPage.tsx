import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass, when } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { EXPERIMENT_SURFACES, type Cohort, type Experiment, type ExperimentSurface, type Funnel } from '../opsTypes';

const FUNNEL_STEPS: Array<[keyof Funnel, string]> = [
  ['registered', 'Registered'],
  ['verified', 'Verified code'],
  ['submitted', 'Submitted profile'],
  ['approved', 'Approved'],
  ['sentInterest', 'Sent an interest'],
  ['matched', 'Matched'],
  ['paid', 'Paid'],
];

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '-');

/** Funnel, weekly cohorts and A/B experiments on the recommendation ranking and the paywall. */
export function AnalyticsPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [days, setDays] = useState(30);
  const [funnel, setFunnel] = useState<Funnel | null>(null);
  const [cohorts, setCohorts] = useState<Cohort[] | null>(null);
  const [experiments, setExperiments] = useState<Experiment[] | null>(null);
  const [key, setKey] = useState('');
  const [surface, setSurface] = useState<ExperimentSurface>('ranking');
  const [description, setDescription] = useState('');
  const [weights, setWeights] = useState<Record<string, number>>({});

  const fetchAll = useCallback(() => Promise.all([opsApi.funnel(token, days), opsApi.cohorts(token, 8), opsApi.experiments(token)]), [token, days]);
  const show = ([f, c, e]: Awaited<ReturnType<typeof fetchAll>>) => {
    setFunnel(f);
    setCohorts(c.items);
    setExperiments(e.items);
  };

  // One action each time: the shared hook refuses a second call while one is in flight and clears the last notice.
  const load = useCallback(async () => {
    const result = await run(fetchAll);
    if (result.ok) show(result.value);
  }, [run, fetchAll]);

  useEffect(() => {
    void load();
  }, [load]);

  const chosen = EXPERIMENT_SURFACES[surface].filter((name) => (weights[name] ?? 0) > 0);

  async function create(event: FormEvent) {
    event.preventDefault();
    const variants = EXPERIMENT_SURFACES[surface].map((name) => ({ name, weight: weights[name] ?? 0 })).filter((v) => v.weight > 0);
    const result = await run(async () => {
      await opsApi.createExperiment(token, { key: key.trim(), surface, description: description.trim(), variants });
      return fetchAll();
    }, 'Experiment saved as a draft. Start it when you are ready.');
    if (!result.ok) return;
    show(result.value);
    setKey('');
    setDescription('');
    setWeights({});
  }

  async function change(experiment: Experiment, action: 'start' | 'stop') {
    const result = await run(
      async () => {
        await opsApi.setExperiment(token, experiment.id, action);
        return fetchAll();
      },
      action === 'start' ? `Started ${experiment.key}.` : `Stopped ${experiment.key}.`,
    );
    if (result.ok) show(result.value);
  }

  return (
    <AdminPageShell
      title="Analytics and experiments"
      intro="How members move from signing up to paying, whether they come back, and A/B tests on recommendations and the paywall."
      error={error}
      notice={notice}
      testId="analytics"
    >
      <Section title="Funnel" testId="analytics-funnel">
        <label className={labelClass}>
          <span>Members who registered in the last</span>
          <select className={selectClass} value={days} data-testid="analytics-days" onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 30, 90, 365].map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        {funnel ? (
          <Table scrollLabel="Funnel">
            <TableHeader>
              <TableRow>
                <TableHead>Step</TableHead>
                <TableHead>Members</TableHead>
                <TableHead>Of registered</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {FUNNEL_STEPS.map(([field, label]) => (
                <TableRow key={field}>
                  <TableCell>{label}</TableCell>
                  <TableCell data-testid={`analytics-funnel-${field}`}>{funnel[field]}</TableCell>
                  <TableCell>{pct(funnel[field], funnel.registered)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </Section>

      <Section title="Weekly cohorts" testId="analytics-cohorts">
        <p className="text-sm text-neutral-400">Members by signup week (Monday, India time). Weeks 1 to 4 count members who opened the app that week.</p>
        {cohorts && cohorts.length > 0 ? (
          <Table scrollLabel="Weekly cohorts">
            <TableHeader>
              <TableRow>
                <TableHead>Week of</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead>Approved</TableHead>
                <TableHead>Paid</TableHead>
                <TableHead>Week 1</TableHead>
                <TableHead>Week 2</TableHead>
                <TableHead>Week 3</TableHead>
                <TableHead>Week 4</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {cohorts.map((c) => (
                <TableRow key={c.week} data-testid="analytics-cohort-row">
                  <TableCell>{c.week}</TableCell>
                  <TableCell>{c.size}</TableCell>
                  <TableCell>{pct(c.approved, c.size)}</TableCell>
                  <TableCell>{pct(c.paid, c.size)}</TableCell>
                  <TableCell>{pct(c.week1, c.size)}</TableCell>
                  <TableCell>{pct(c.week2, c.size)}</TableCell>
                  <TableCell>{pct(c.week3, c.size)}</TableCell>
                  <TableCell>{pct(c.week4, c.size)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-neutral-400">No signups in this period.</p>
        )}
      </Section>

      <Section title="New experiment" testId="analytics-new-experiment">
        <form className="space-y-3" onSubmit={(e) => void create(e)}>
          <label className={labelClass}>
            <span>Key (lowercase, for example ranking-newest-2027)</span>
            <Input data-testid="experiment-key" value={key} maxLength={60} onChange={(e) => setKey(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>Where</span>
            <select
              className={selectClass}
              value={surface}
              data-testid="experiment-surface"
              onChange={(e) => {
                setSurface(e.target.value as ExperimentSurface);
                setWeights({});
              }}
            >
              <option value="ranking">Daily recommendations order</option>
              <option value="paywall">Paywall price order</option>
            </select>
          </label>
          <label className={labelClass}>
            <span>What it tests (optional)</span>
            <Input data-testid="experiment-description" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <fieldset className="space-y-2">
            <legend className="text-sm text-neutral-300">Variants and weights (leave 0 to leave a variant out; the first is the control)</legend>
            {EXPERIMENT_SURFACES[surface].map((name) => (
              <label key={name} className="flex items-center gap-3 text-sm text-neutral-300">
                <span className="w-32">{name}</span>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  className="w-24"
                  data-testid={`experiment-weight-${name}`}
                  value={weights[name] ?? 0}
                  onChange={(e) => setWeights((w) => ({ ...w, [name]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))}
                />
              </label>
            ))}
          </fieldset>
          <Button type="submit" data-testid="experiment-create" disabled={busy || key.trim().length < 3 || chosen.length < 2}>
            Save as draft
          </Button>
        </form>
      </Section>

      <Section title="Experiments" testId="analytics-experiments">
        {experiments && experiments.length > 0 ? (
          <ul className="space-y-4">
            {experiments.map((x) => (
              <li key={x.id} className="space-y-2 rounded-md border border-neutral-800 p-4" data-testid="experiment-row">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong>{x.key}</strong>
                  <span className="text-xs text-neutral-400" data-testid="experiment-status">
                    {x.surface} · {x.status}
                    {x.startedAt ? ` · started ${when(x.startedAt)}` : ''}
                    {x.stoppedAt ? ` · stopped ${when(x.stoppedAt)}` : ''}
                  </span>
                </div>
                {x.description ? <p className="text-sm text-neutral-300">{x.description}</p> : null}
                <Table scrollLabel={`Results for ${x.key}`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Variant</TableHead>
                      <TableHead>Weight</TableHead>
                      <TableHead>Members</TableHead>
                      <TableHead>{x.surface === 'ranking' ? 'Opened a profile' : 'Saw paywall'}</TableHead>
                      <TableHead>Started checkout</TableHead>
                      <TableHead>Sent interest</TableHead>
                      <TableHead>Paid</TableHead>
                      <TableHead>z vs control</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {x.results.map((r) => (
                      <TableRow key={r.variant}>
                        <TableCell>{r.variant}</TableCell>
                        <TableCell>{r.weight}</TableCell>
                        <TableCell>{r.assigned}</TableCell>
                        <TableCell>{pct(x.surface === 'ranking' ? r.opened : r.paywall, r.assigned)}</TableCell>
                        <TableCell>{pct(r.checkout, r.assigned)}</TableCell>
                        <TableCell>{pct(r.interested, r.assigned)}</TableCell>
                        <TableCell>{pct(r.paid, r.assigned)}</TableCell>
                        <TableCell>{r.paidZ === null ? '-' : r.paidZ}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="text-xs text-neutral-400">A z score above 1.96 or below -1.96 is a meaningful difference in paid rate (95%).</p>
                {x.status === 'draft' ? (
                  <Button size="sm" disabled={busy} data-testid="experiment-start" onClick={() => void change(x, 'start')}>
                    Start
                  </Button>
                ) : x.status === 'running' ? (
                  <Button size="sm" variant="outline" disabled={busy} data-testid="experiment-stop" onClick={() => void change(x, 'stop')}>
                    Stop
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-neutral-400">No experiments yet.</p>
        )}
      </Section>
    </AdminPageShell>
  );
}
