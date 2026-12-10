import { useCallback, useEffect, useState } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { useAdminAction } from '../lib/useAdminAction';
import { TAXONOMY_KINDS, type TaxonomyKind, type TaxonomyValue } from '../opsTypes';

/**
 * The lists members pick from (religion, community, education, occupation, language). A value is hidden,
 * never deleted, so profiles that already use it keep showing it.
 */
export function TaxonomyPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [kind, setKind] = useState<TaxonomyKind>('community');
  const [items, setItems] = useState<TaxonomyValue[] | null>(null);
  const [value, setValue] = useState('');

  const load = useCallback(async () => {
    const result = await run(() => opsApi.taxonomy(token, kind));
    if (result.ok) setItems(result.value.items);
  }, [kind, run, token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    const next = value.trim();
    const sortOrder = (items ?? []).reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10;
    const result = await run(() => opsApi.createTaxonomy(token, { kind, value: next, sortOrder }), `${next} added.`);
    if (!result.ok) return;
    setItems((current) => [...(current ?? []), result.value]);
    setValue('');
  }

  async function update(item: TaxonomyValue, change: { isActive?: boolean; sortOrder?: number }, success: string) {
    const result = await run(() => opsApi.updateTaxonomy(token, item.id, change), success);
    if (!result.ok) return;
    setItems((current) => (current ?? []).map((entry) => (entry.id === item.id ? result.value : entry)).sort((a, b) => a.sortOrder - b.sortOrder || a.value.localeCompare(b.value)));
  }

  return (
    <AdminPageShell
      title="Profile lists"
      intro="The values offered to members (served at /taxonomy/:kind). Hiding a value takes it out of the choices; profiles that already use it are not changed. Note: the profile forms do not read these lists yet."
      error={error}
      notice={notice}
      testId="taxonomy"
    >
      <label className={labelClass}>
        List
        <select data-testid="taxonomy-kind" className={`${selectClass} block`} value={kind} onChange={(event) => setKind(event.target.value as TaxonomyKind)}>
          {TAXONOMY_KINDS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>

      <Section title={`Values: ${kind}`} testId="taxonomy-list">
        {items === null ? null : items.length === 0 ? (
          <p className="text-sm text-neutral-300">No values in this list yet.</p>
        ) : (
          <Table scrollLabel="Values">
            <TableHeader>
              <TableRow>
                <TableHead>Value</TableHead>
                <TableHead>Shown</TableHead>
                <TableHead>Order</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item, index) => (
                <TableRow key={item.id} data-testid="taxonomy-row">
                  <TableCell className={item.isActive ? '' : 'text-neutral-400 line-through'}>{item.value}</TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant={item.isActive ? 'default' : 'outline'}
                      role="switch"
                      aria-checked={item.isActive}
                      aria-label={`${item.value} ${item.isActive ? 'shown' : 'hidden'}`}
                      disabled={busy}
                      onClick={() => void update(item, { isActive: !item.isActive }, `${item.value} is now ${item.isActive ? 'hidden' : 'shown'}.`)}
                    >
                      {item.isActive ? 'Shown' : 'Hidden'}
                    </Button>
                  </TableCell>
                  <TableCell className="space-x-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Move ${item.value} up`}
                      disabled={busy || index === 0}
                      onClick={() => void update(item, { sortOrder: Math.max(0, items[index - 1].sortOrder - 1) }, `${item.value} moved up.`)}
                    >
                      Up
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Move ${item.value} down`}
                      disabled={busy || index === items.length - 1}
                      onClick={() => void update(item, { sortOrder: items[index + 1].sortOrder + 1 }, `${item.value} moved down.`)}
                    >
                      Down
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim()) void add();
          }}
        >
          <label className={labelClass}>
            New value
            <Input data-testid="taxonomy-value" value={value} maxLength={100} onChange={(event) => setValue(event.target.value)} />
          </label>
          <Button type="submit" data-testid="taxonomy-add" disabled={busy || value.trim() === ''}>
            Add
          </Button>
        </form>
      </Section>
    </AdminPageShell>
  );
}
