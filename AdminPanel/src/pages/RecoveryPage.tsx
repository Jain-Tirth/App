import { useState, type FormEvent } from 'react';
import { opsApi } from '../api';
import { AdminPageShell, Section, labelClass, selectClass } from '../components/AdminPageShell';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { useAdminAction } from '../lib/useAdminAction';

const PROOFS: Array<[string, string]> = [
  ['kycDocument', 'ID document matched the KYC record'],
  ['videoCall', 'Video call: face matched the KYC photo'],
  ['registeredMobileCall', 'Call to the mobile number on record'],
  ['inPerson', 'In person'],
];

/**
 * Support-assisted recovery of a hijacked account (SEC-36). Only after checking the account holder's identity: the
 * check is recorded, everyone is signed out, the password stops working, and the old email gets a 72-hour undo link.
 */
export function RecoveryPage({ token }: { token: string }) {
  const { busy, error, notice, run } = useAdminAction();
  const [member, setMember] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [proof, setProof] = useState('kycDocument');
  const [note, setNote] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const digits = mobile.replace(/\D/g, '');
    const result = await run(
      () =>
        opsApi.recoverContact(token, member.trim(), {
          newEmail: newEmail.trim(),
          ...(digits ? { countryCode: '+91', mobileNumber: digits.slice(-10) } : {}),
          identityProof: proof,
          proofNote: note.trim(),
        }),
      'Account moved to the new email. The member must use "Forgot password"; the old email can undo this for 72 hours.',
    );
    if (result.ok) {
      setMember('');
      setNewEmail('');
      setMobile('');
      setNote('');
    }
  }

  const ready = member.trim().length >= 32 && /.+@.+\..+/.test(newEmail) && note.trim().length >= 10 && (mobile === '' || mobile.replace(/\D/g, '').length >= 10);

  return (
    <AdminPageShell
      title="Account recovery"
      intro="Move a hijacked account to the owner's new email (and mobile). Only after you have checked who you are talking to."
      error={error}
      notice={notice}
      testId="recovery"
      width="narrow"
    >
      <Section title="Recover an account" testId="recovery-form">
        <form className="space-y-3" onSubmit={(e) => void submit(e)}>
          <label className={labelClass}>
            <span>Profile ID</span>
            <Input data-testid="recovery-member" value={member} maxLength={36} onChange={(e) => setMember(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>New email</span>
            <Input data-testid="recovery-email" type="email" value={newEmail} maxLength={150} onChange={(e) => setNewEmail(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>New mobile (optional, 10 digits, India)</span>
            <Input data-testid="recovery-mobile" inputMode="numeric" value={mobile} maxLength={14} onChange={(e) => setMobile(e.target.value)} />
          </label>
          <label className={labelClass}>
            <span>How you checked their identity</span>
            <select className={selectClass} data-testid="recovery-proof" value={proof} onChange={(e) => setProof(e.target.value)}>
              {PROOFS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className={labelClass}>
            <span>What you checked (kept in the audit trail)</span>
            <Textarea data-testid="recovery-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Button type="submit" data-testid="recovery-submit" disabled={busy || !ready}>
            Recover account
          </Button>
        </form>
      </Section>
    </AdminPageShell>
  );
}
