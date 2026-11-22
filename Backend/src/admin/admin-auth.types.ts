export interface AdminTokenPayload {
  sub: string;
  email: string;
  role: 'admin';
  /** Session version at login; a missing claim counts as 0. */
  sv?: number;
}
