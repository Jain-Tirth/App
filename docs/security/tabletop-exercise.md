# Tabletop exercise (SEC-24)

A tabletop is a meeting where the people in `incident-response-plan.md` talk through a made-up incident, step by step,
without touching any system. Plan 90 minutes. The goal is to find what is unclear, not to pass.

## Scenario 1: stolen backup (SEV1)

Facts, given one at a time by the facilitator:

1. 09:10 A security researcher emails that they can download a file named like one of our database backups from a public storage link.
2. 09:25 You confirm the file is real. It is 11 days old. It contains member accounts, hashed passwords and encrypted identity-document records.
3. 09:40 The link has been public for at least 3 weeks. Access logs for it are not enabled.
4. 10:15 A member posts on social media that they received a scam call mentioning details from their profile.

Questions for each step: who decides? what do we do in the next 15 minutes? what do we say, to whom, by when? what do we not yet know and how do we find out?

## Scenario 2: admin account taken over (SEV1)

1. 22:30 The security alert "many refused admin requests" fires, then the on-call sees an admin signed in from a new country.
2. 22:45 The audit log shows that admin viewed 300 members' pages and issued a refund.
3. 23:10 That admin says they never signed in.

## What to write down afterwards

| Question | Answer |
|---|---|
| Did everyone know their role and how to reach the others? | |
| Could we find, within 15 minutes, which members were affected? | |
| Did we know the deadlines for telling the regulator and members? | |
| Who would have sent the member message, and was the wording ready? | |
| What can we not do today that the plan assumes? | |
| Actions (owner, date) | |

## Record

| Date | Scenario | Who took part | Findings and actions | Facilitator |
|---|---|---|---|---|
| [TO BE FILLED: first exercise, before launch] | | | | |
