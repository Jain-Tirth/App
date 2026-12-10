/** The invite code from a ?ref= link, upper-cased, or null when it cannot be one (8 letters and digits, no 0/1/O/I/L). */
export function referralCodeFrom(value: string | null): string | null {
  const code = value?.trim().toUpperCase() ?? '';
  return /^[A-Z2-9]{8}$/.test(code) ? code : null;
}

/** The text shared on WhatsApp and other apps. */
export function inviteMessage(link: string): string {
  return `Join me on Dhobi Matrimony, a verified matrimony service for our community: ${link}`;
}
