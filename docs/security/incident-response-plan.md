# Incident response plan (SEC-24)

Status: **DRAFT written by engineering. Not valid until the people, contacts and legal timelines marked
`[TO BE FILLED]` are completed and a tabletop exercise has been run (see `tabletop-exercise.md`).**

Scope: any event that puts members' personal data (profiles, identity documents, messages, payment details) at risk of
exposure, loss, alteration or unavailability, or that lets someone act as a member or an admin without being them.

## 1. Roles

| Role | Person | Backup | How to reach them |
|---|---|---|---|
| Incident lead (decides severity, runs the incident) | [TO BE FILLED] | [TO BE FILLED] | [TO BE FILLED] |
| Technical lead (contain, investigate, fix) | [TO BE FILLED] | [TO BE FILLED] | [TO BE FILLED] |
| Communications (members, press) | [TO BE FILLED] | [TO BE FILLED] | [TO BE FILLED] |
| Legal / data-protection contact (regulator notices) | [TO BE FILLED] | [TO BE FILLED] | [TO BE FILLED] |
| Scribe (keeps the timeline) | [TO BE FILLED] | [TO BE FILLED] | [TO BE FILLED] |

A role with nobody behind it is a gap in the plan. The incident lead can be anyone on the list who is awake: do not wait for the "right" person.

## 2. Severity

| Level | Meaning | Examples | Response |
|---|---|---|---|
| **SEV1** | Confirmed or likely exposure of personal data, or attacker control of admin or production | Database or backup copied; identity documents (Aadhaar, PAN) readable by others; admin account taken over; payment webhook secret leaked | Start now, any hour. Lead, technical lead and legal join within 30 minutes. Notification clock (section 4) starts. |
| **SEV2** | Serious weakness being exploited, no confirmed data exposure | Credential-stuffing wave with some accounts taken over; a bug letting members read others' profile fields | Same day. Lead and technical lead. Legal informed. |
| **SEV3** | Contained or low impact | Single account takeover; vulnerability reported and not exploited | Next working day. Technical lead. |

When unsure, choose the higher level and lower it later.

## 3. First hour (SEV1 and SEV2)

1. **Open the incident.** The lead starts a private channel and the scribe starts a timeline (UTC time, who, what). Every later step is written there.
2. **Contain before you investigate.** Pick the least damaging action that stops the loss:
   - switch maintenance mode on (`PUT /admin/operations/maintenance`) to stop member traffic while keeping the admin API and payment webhooks reachable;
   - revoke sessions: bump `sessionVersion` for the affected members (or all members), which ends their access tokens, refresh tokens and sockets;
   - rotate secrets: JWT secret, payment webhook secret and keys, KYC and chat encryption keys, database credentials, storage keys (rotating a key that encrypts stored data needs a re-encryption plan first; see the runbook for that key);
   - restrict the admin panel to known networks (`ADMIN_IP_ALLOWLIST`) and switch a feature off with a feature flag.
3. **Preserve evidence.** Do not delete logs or the compromised system until a copy exists. The security signal counts (`SecurityEvents`), alerts (`SecurityAlerts`), admin audit log and request logs are the first sources.
4. **Decide severity and who must be told** (section 4), with legal.

## 4. Telling people

Timelines below are the engineering team's understanding and **must be confirmed by counsel before launch**.

| Who | When | Who sends | Content |
|---|---|---|---|
| CERT-In (India) | Within 6 hours of noticing a reportable cyber incident (CERT-In directions of April 2022) | Legal / technical lead | What happened, systems, time noticed, contact |
| Data Protection Board of India | As soon as the breach is known, with a fuller report within 72 hours (Digital Personal Data Protection Act 2023 and its rules) | Legal | Nature, extent, timing, likely impact, steps taken |
| Affected members | Without delay once confirmed that their data is affected | Communications | Plain words: what happened, what data, what we did, what they should do (change password, watch for scams), where to ask. In-app notice, email, SMS for the most serious. Use the broadcast tool for in-app and email; never include secrets or links asking for passwords. |
| Payment provider and banks | If card or payment data or the webhook secret is involved | Technical lead | Per their procedure |
| Law enforcement | If crime is suspected and legal advises | Legal | |

[TO BE FILLED: regulator contact details and portal links, confirmed deadlines, template wording approved by counsel.]

## 5. After

- Fix the cause, then lift containment step by step, watching the security signals.
- Within 5 working days: a written review (what happened, what worked, what did not, what changes), shared with everyone on the roles list.
- Update this plan and the alert rules with what was learned.

## 6. Keeping the plan alive

- A tabletop exercise **before launch** and **every year** (`tabletop-exercise.md`); record the date and findings in the table there.
- Review this plan after every SEV1 or SEV2 and whenever someone on the roles list changes.

Last reviewed: [TO BE FILLED]
