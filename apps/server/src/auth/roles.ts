import {
  artifactShares,
  type Database,
  signupRules,
  teamInvites,
  teamMembers,
  teams,
  type UserRole,
  user,
} from '@artifact-center/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { Config } from '../config';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Which role an email gets when it signs in, or null when it may not sign in at all:
 * - `admin`: listed in ADMIN_EMAILS
 * - `member`: the email or its domain is on the sign-up allowlist (environment or the admin page)
 * - `viewer`: not on the allowlist, but someone shared an artifact with this email, or it is invited to or a member
 *   of a team
 */
export async function roleForEmail(db: Database, config: Config, rawEmail: string): Promise<UserRole | null> {
  const email = normalizeEmail(rawEmail);
  if (config.adminEmails.includes(email)) return 'admin';
  const domain = email.slice(email.lastIndexOf('@') + 1);
  if (config.signupEmails.includes(email) || config.signupDomains.includes(domain)) return 'member';
  const [byEmail] = await db
    .select({ value: signupRules.value })
    .from(signupRules)
    .where(and(eq(signupRules.kind, 'email'), eq(signupRules.value, email)))
    .limit(1);
  if (byEmail) return 'member';
  const [byDomain] = await db
    .select({ value: signupRules.value })
    .from(signupRules)
    .where(and(eq(signupRules.kind, 'domain'), eq(signupRules.value, domain)))
    .limit(1);
  if (byDomain) return 'member';
  const [shared] = await db
    .select({ email: artifactShares.email })
    .from(artifactShares)
    .where(eq(artifactShares.email, email))
    .limit(1);
  if (shared) return 'viewer';
  const [invited] = await db
    .select({ email: teamInvites.email })
    .from(teamInvites)
    .where(eq(teamInvites.email, email))
    .limit(1);
  if (invited) return 'viewer';
  const [member] = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .innerJoin(user, eq(user.id, teamMembers.userId))
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(user.email, email), isNull(teams.deletedAt)))
    .limit(1);
  return member ? 'viewer' : null;
}

export function canPublish(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'member';
}
