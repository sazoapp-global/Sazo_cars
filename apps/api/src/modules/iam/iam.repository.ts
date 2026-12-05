// Data access for Identity & Access. Owns the `iam` schema.
import { Inject, Injectable } from '@nestjs/common';
import pg from 'pg';
import { withTx } from '../../platform/sql.js';
import type { Sql } from '../../platform/sql.js';
import { DB_POOL } from '../../platform/tokens.js';

export type OrgStatus = 'pending_verification' | 'approved' | 'rejected' | 'suspended';

export interface UserRow {
  id: string; displayName: string; phone: string | null; email: string | null; status: string;
  surname: string | null; firstName: string | null; middleName: string | null; gender: 'male' | 'female' | null;
  emailVerified: boolean; dobCiphertext: Buffer | null; dobKeyVersion: number | null;
}
const USER_COLS = `id, display_name AS "displayName", phone_e164 AS phone, email, status, surname, first_name AS "firstName",
  middle_name AS "middleName", gender, email_verified_at IS NOT NULL AS "emailVerified", dob_ciphertext AS "dobCiphertext", dob_key_version AS "dobKeyVersion"`;

export type OtpPurpose = 'sign_in' | 'change_phone' | 'reset_password' | 'add_phone';
export type SecondStepChannel = 'sms' | 'email' | 'authenticator' | 'password';

export interface NewAccount {
  surname: string; firstName: string; middleName?: string | null; displayName: string; gender: 'male' | 'female';
  dobCiphertext: Buffer; dobKeyVersion: number; phone?: string | null; email?: string | null; emailVerified?: boolean;
}
export interface MembershipRow {
  organisationId: string; organisationName: string; organisationType: string; organisationStatus: OrgStatus;
  role: string; status: 'invited' | 'active' | 'removed'; permissions: string[];
}
export interface OrganisationRow {
  id: string; type: string; legalName: string; tradingName: string | null; registrationNumber: string | null;
  district: string | null; status: OrgStatus; createdAt: string;
}

const ORG_COLS = `id, type, legal_name AS "legalName", trading_name AS "tradingName", registration_number AS "registrationNumber",
  district, status, created_at AS "createdAt"`;

@Injectable()
export class IamRepository {
  constructor(@Inject(DB_POOL) private readonly pool: pg.Pool) {}

  // ---------- users
  async userByPhone(phone: string): Promise<UserRow | undefined> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${USER_COLS} FROM iam.users WHERE phone_e164 = $1`, [phone]);
    return rows[0];
  }

  async userById(id: string): Promise<UserRow | undefined> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${USER_COLS} FROM iam.users WHERE id = $1`, [id]);
    return rows[0];
  }

  async userByEmail(email: string): Promise<UserRow | undefined> {
    const { rows } = await this.pool.query<UserRow>(`SELECT ${USER_COLS} FROM iam.users WHERE lower(email) = lower($1) AND status <> 'deleted'`, [email]);
    return rows[0];
  }

  /** Scripts, tests and staff added by a manager: a phone account with a display name only (details completed at first log-in). */
  async createUser(sql: Sql, displayName: string, phone: string): Promise<string> {
    const first = displayName.trim().split(/\s+/)[0] ?? displayName;
    const rest = displayName.trim().slice(first.length).trim();
    const { rows } = await sql.query<{ id: string }>(
      `INSERT INTO iam.users (display_name, phone_e164, first_name, surname) VALUES ($1, $2, $3, $4) RETURNING id`, [displayName, phone, first, rest || null]);
    await sql.query(`INSERT INTO iam.auth_identities (user_id, provider, subject, verified_at) VALUES ($1, 'phone_otp', $2, now())`, [rows[0]!.id, phone]);
    return rows[0]!.id;
  }

  async assignPlatformRole(sql: Sql, userId: string, roleCode: string): Promise<void> {
    await sql.query(
      `INSERT INTO iam.platform_role_assignments (user_id, role_id) SELECT $1, id FROM iam.roles WHERE code = $2 AND scope = 'platform'
       ON CONFLICT DO NOTHING`, [userId, roleCode]);
  }

  async platformRolesAndPermissions(userId: string): Promise<{ roles: string[]; permissions: string[] }> {
    const { rows } = await this.pool.query<{ role: string; perms: string[] }>(
      `SELECT r.code AS role, COALESCE(array_agg(rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS perms
         FROM iam.platform_role_assignments a JOIN iam.roles r ON r.id = a.role_id
         LEFT JOIN iam.role_permissions rp ON rp.role_id = r.id
        WHERE a.user_id = $1 GROUP BY r.code`, [userId]);
    return { roles: rows.map((r) => r.role), permissions: [...new Set(rows.flatMap((r) => r.perms))] };
  }

  async memberships(userId: string): Promise<MembershipRow[]> {
    const { rows } = await this.pool.query<MembershipRow>(
      `SELECT o.id AS "organisationId", COALESCE(o.trading_name, o.legal_name) AS "organisationName", o.type AS "organisationType",
              o.status AS "organisationStatus", r.code AS role, m.status,
              COALESCE(array_agg(rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
         FROM iam.memberships m JOIN iam.organisations o ON o.id = m.organisation_id JOIN iam.roles r ON r.id = m.role_id
         LEFT JOIN iam.role_permissions rp ON rp.role_id = r.id
        WHERE m.user_id = $1 AND m.status <> 'removed'
        GROUP BY o.id, r.code, m.status`, [userId]);
    return rows;
  }

  async members(organisationId: string): Promise<{ userId: string; displayName: string; role: string; status: 'invited' | 'active' | 'removed'; joinedAt: string | null }[]> {
    const { rows } = await this.pool.query(
      `SELECT u.id AS "userId", u.display_name AS "displayName", r.code AS role, m.status, m.joined_at AS "joinedAt"
         FROM iam.memberships m JOIN iam.users u ON u.id = m.user_id JOIN iam.roles r ON r.id = m.role_id
        WHERE m.organisation_id = $1 AND m.status <> 'removed' ORDER BY m.created_at`, [organisationId]);
    return rows.map((r) => ({ ...r, joinedAt: r.joinedAt ? new Date(r.joinedAt).toISOString() : null }));
  }

  /** Phone numbers of an organisation's active managers (to tell them about decisions). */
  /** Businesses the user belongs to, with where their verification stands (the SAZO reviewer's note when more is needed). */
  async myOrganisations(userId: string) {
    const { rows } = await this.pool.query(
      `SELECT o.id, o.type, o.legal_name AS "legalName", o.trading_name AS "tradingName", o.status, r.code AS role,
              vc.status AS "verificationStatus", CASE WHEN vc.status = 'info_requested' THEN vc.decision_reason END AS "infoRequested",
              COALESCE(cardinality(vc.submitted_evidence_ids), 0) AS "documents"
         FROM iam.memberships m JOIN iam.organisations o ON o.id = m.organisation_id JOIN iam.roles r ON r.id = m.role_id
         LEFT JOIN LATERAL (SELECT * FROM iam.verification_cases v WHERE v.organisation_id = o.id ORDER BY created_at DESC LIMIT 1) vc ON true
        WHERE m.user_id = $1 AND m.status = 'active' ORDER BY o.created_at`, [userId]);
    return rows;
  }

  /** Add documents to the open verification case; answering a request for information re-opens it for review. */
  async addVerificationDocuments(sql: Sql, organisationId: string, evidenceIds: string[]): Promise<boolean> {
    const r = await sql.query(
      `UPDATE iam.verification_cases SET submitted_evidence_ids = (SELECT array_agg(DISTINCT x) FROM unnest(submitted_evidence_ids || $2::uuid[]) x),
              status = CASE WHEN status = 'info_requested' THEN 'open' ELSE status END
        WHERE id = (SELECT id FROM iam.verification_cases WHERE organisation_id = $1 AND status IN ('open','info_requested') ORDER BY created_at DESC LIMIT 1)`,
      [organisationId, evidenceIds]);
    return r.rowCount === 1;
  }

  async verificationDocuments(organisationId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ ids: string[] }>(
      'SELECT submitted_evidence_ids AS ids FROM iam.verification_cases WHERE organisation_id = $1 ORDER BY created_at DESC LIMIT 1', [organisationId]);
    return rows[0]?.ids ?? [];
  }

  async managerPhones(organisationId: string): Promise<{ userId: string; phone: string }[]> {
    const { rows } = await this.pool.query<{ userId: string; phone: string }>(
      `SELECT u.id AS "userId", u.phone_e164 AS phone FROM iam.memberships m JOIN iam.users u ON u.id = m.user_id JOIN iam.roles r ON r.id = m.role_id
        WHERE m.organisation_id = $1 AND m.status = 'active' AND r.code = 'org_manager' AND u.phone_e164 IS NOT NULL`, [organisationId]);
    return rows;
  }

  /** Approved brokers who can be named on a sale (D-185): the broker role, an active account. Surname first. */
  async approvedBrokers(userIds?: string[]): Promise<{ userId: string; name: string }[]> {
    const { rows } = await this.pool.query<{ userId: string; name: string }>(
      `SELECT u.id AS "userId", u.display_name AS name FROM iam.users u
         JOIN iam.platform_role_assignments a ON a.user_id = u.id JOIN iam.roles r ON r.id = a.role_id AND r.code = 'broker'
        WHERE u.status = 'active' AND u.deleted_at IS NULL AND ($1::uuid[] IS NULL OR u.id = ANY($1)) ORDER BY u.display_name`, [userIds ?? null]);
    return rows;
  }

  async displayNames(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const { rows } = await this.pool.query<{ id: string; display_name: string }>('SELECT id, display_name FROM iam.users WHERE id = ANY($1)', [userIds]);
    return new Map(rows.map((r) => [r.id, r.display_name]));
  }

  // Logos and photos (D-186) ---------------------------------------------------------------------------------

  /** Each business's logo now (the newest row, when it has a picture): business id → picture id. */
  async logoIds(organisationIds: string[]): Promise<Map<string, string>> {
    if (!organisationIds.length) return new Map();
    const { rows } = await this.pool.query<{ org: string; id: string }>(
      `SELECT org, id FROM (SELECT DISTINCT ON (organisation_id) organisation_id AS org, id, bytes IS NOT NULL AS has
         FROM iam.organisation_logos WHERE organisation_id = ANY($1) ORDER BY organisation_id, created_at DESC, id DESC) x WHERE has`, [organisationIds]);
    return new Map(rows.map((r) => [r.org, r.id]));
  }

  /** Each person's photo: user id → picture id. */
  async photoIds(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const { rows } = await this.pool.query<{ user_id: string; id: string }>(`SELECT user_id, id FROM iam.user_photos WHERE user_id = ANY($1)`, [userIds]);
    return new Map(rows.map((r) => [r.user_id, r.id]));
  }

  async addLogo(sql: Sql, organisationId: string, setBy: string, picture: { bytes: Buffer; mime: string } | null): Promise<string> {
    const { rows: [r] } = await sql.query<{ id: string }>(
      `INSERT INTO iam.organisation_logos (organisation_id, bytes, mime, set_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [organisationId, picture?.bytes ?? null, picture?.mime ?? null, setBy]);
    return r!.id;
  }

  /** Every change to a business's logo, newest first. */
  async logoHistory(organisationId: string): Promise<{ id: string; hasPicture: boolean; setBy: string; createdAt: Date }[]> {
    const { rows } = await this.pool.query<{ id: string; has: boolean; set_by: string; created_at: Date }>(
      `SELECT id, bytes IS NOT NULL AS has, set_by, created_at FROM iam.organisation_logos WHERE organisation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100`, [organisationId]);
    return rows.map((r) => ({ id: r.id, hasPicture: r.has, setBy: r.set_by, createdAt: r.created_at }));
  }

  async setPhoto(sql: Sql, userId: string, picture: { bytes: Buffer; mime: string } | null): Promise<string | null> {
    await sql.query(`DELETE FROM iam.user_photos WHERE user_id = $1`, [userId]);
    if (!picture) return null;
    return (await sql.query<{ id: string }>(`INSERT INTO iam.user_photos (user_id, bytes, mime) VALUES ($1, $2, $3) RETURNING id`, [userId, picture.bytes, picture.mime])).rows[0]!.id;
  }

  /** A logo (any a business has used) or a person's current photo, by its id. */
  async picture(id: string): Promise<{ bytes: Buffer; mime: string } | undefined> {
    const { rows: [r] } = await this.pool.query<{ bytes: Buffer; mime: string }>(
      `SELECT bytes, mime FROM iam.organisation_logos WHERE id = $1 AND bytes IS NOT NULL
       UNION ALL SELECT bytes, mime FROM iam.user_photos WHERE id = $1`, [id]);
    return r;
  }

  /** First names only (public review authors): the stored first name, or the first word of older display names. */
  async firstNames(userIds: string[]): Promise<Map<string, string>> {
    if (!userIds.length) return new Map();
    const { rows } = await this.pool.query<{ id: string; name: string }>(
      `SELECT id, COALESCE(first_name, split_part(display_name, ' ', 1)) AS name FROM iam.users WHERE id = ANY($1) AND status <> 'deleted'`, [userIds]);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ---------- one-time codes
  async recentOtpCount(phone: string, minutes: number): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM iam.otp_challenges WHERE phone_e164 = $1 AND created_at > now() - make_interval(mins => $2)`, [phone, minutes]);
    return rows[0]!.n;
  }

  async createOtp(phone: string, codeHmac: string, ttlMinutes: number, purpose: OtpPurpose = 'sign_in', userId: string | null = null): Promise<void> {
    await this.pool.query(
      `INSERT INTO iam.otp_challenges (phone_e164, code_hmac, expires_at, purpose, user_id) VALUES ($1, $2, now() + make_interval(mins => $3), $4, $5)`,
      [phone, codeHmac, ttlMinutes, purpose, userId]);
  }

  async latestOpenOtp(phone: string, purpose: OtpPurpose = 'sign_in', userId: string | null = null): Promise<{ id: string; codeHmac: string; attempts: number } | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, code_hmac AS "codeHmac", attempts FROM iam.otp_challenges
        WHERE phone_e164 = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3 AND consumed_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT 1`, [phone, purpose, userId]);
    return rows[0];
  }

  // ---------- account settings
  /** False if another account already has this number. */
  async setPhone(userId: string, phone: string): Promise<boolean> {
    try {
      await withTx(this.pool, async (tx) => {
        await tx.query(`UPDATE iam.users SET phone_e164 = $2 WHERE id = $1`, [userId, phone]);
        await tx.query(`UPDATE iam.auth_identities SET subject = $2 WHERE user_id = $1 AND provider = 'phone_otp'`, [userId, phone]);
      });
      return true;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return false;
      throw err;
    }
  }

  async sessions(userId: string): Promise<{ id: string; userAgent: string | null; createdAt: Date; lastUsedAt: Date }[]> {
    const { rows } = await this.pool.query(
      `SELECT id, user_agent AS "userAgent", created_at AS "createdAt", COALESCE(rotated_at, created_at) AS "lastUsedAt" FROM iam.sessions
        WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY COALESCE(rotated_at, created_at) DESC`, [userId]);
    return rows;
  }

  async revokeUserSession(userId: string, sessionId: string, reason: string): Promise<boolean> {
    const r = await this.pool.query(`UPDATE iam.sessions SET revoked_at = now(), revoked_reason = $3 WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL`, [userId, sessionId, reason]);
    return r.rowCount === 1;
  }

  async revokeAllSessions(userId: string, reason: string, exceptId?: string): Promise<number> {
    const r = await this.pool.query(`UPDATE iam.sessions SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL AND id IS DISTINCT FROM $3`,
      [userId, reason, exceptId ?? null]);
    return r.rowCount ?? 0;
  }

  /** Organisations where this person is the only active manager (they must hand over before leaving). */
  async soleManagerOf(userId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ name: string }>(
      `SELECT COALESCE(o.trading_name, o.legal_name) AS name FROM iam.memberships m JOIN iam.roles r ON r.id = m.role_id JOIN iam.organisations o ON o.id = m.organisation_id
        WHERE m.user_id = $1 AND m.status = 'active' AND r.code = 'org_manager'
          AND EXISTS (SELECT 1 FROM iam.memberships x WHERE x.organisation_id = m.organisation_id AND x.user_id <> $1 AND x.status = 'active')
          AND NOT EXISTS (SELECT 1 FROM iam.memberships x JOIN iam.roles xr ON xr.id = x.role_id
                           WHERE x.organisation_id = m.organisation_id AND x.user_id <> $1 AND x.status = 'active' AND xr.code = 'org_manager')`, [userId]);
    return rows.map((r) => r.name);
  }

  /** Remove the person: no name, phone or email; memberships ended; every device signed out. Their id stays on records they entered. */
  async anonymise(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE iam.users SET status = 'deleted', deleted_at = now(), display_name = 'Deleted account', phone_e164 = NULL, email = NULL, email_verified_at = NULL,
              surname = NULL, first_name = NULL, middle_name = NULL, gender = NULL, dob_ciphertext = NULL, dob_key_version = NULL WHERE id = $1`, [userId]);
    await this.pool.query(`DELETE FROM iam.auth_identities WHERE user_id = $1 AND provider IN ('password', 'google')`, [userId]);
    await this.pool.query(`DELETE FROM iam.user_photos WHERE user_id = $1`, [userId]);
    await this.pool.query(`UPDATE iam.email_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [userId]);
    await this.forgetDevices(userId);
    await this.pool.query(`UPDATE iam.memberships SET status = 'removed' WHERE user_id = $1`, [userId]);
    await this.pool.query(`UPDATE iam.auth_identities SET subject = 'deleted:' || id WHERE user_id = $1`, [userId]);
    await this.revokeAllSessions(userId, 'account_deleted');
  }

  async otpAttempt(id: string, success: boolean): Promise<void> {
    await this.pool.query(
      success ? 'UPDATE iam.otp_challenges SET consumed_at = now() WHERE id = $1' : 'UPDATE iam.otp_challenges SET attempts = attempts + 1 WHERE id = $1',
      [id]);
  }

  // ---------- sessions
  async createSession(userId: string, refreshHash: string, ttlDays: number, userAgent?: string): Promise<string> {
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO iam.sessions (user_id, refresh_hash, user_agent, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4)) RETURNING id`,
      [userId, refreshHash, userAgent ?? null, ttlDays]);
    return rows[0]!.id;
  }

  async sessionByRefresh(hash: string): Promise<{ id: string; userId: string; revoked: boolean; expired: boolean; idleSeconds: number } | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, user_id AS "userId", revoked_at IS NOT NULL AS revoked, expires_at <= now() AS expired,
              EXTRACT(EPOCH FROM (now() - COALESCE(rotated_at, created_at)))::float AS "idleSeconds"
         FROM iam.sessions WHERE refresh_hash = $1`, [hash]);
    return rows[0];
  }

  async sessionByPreviousRefresh(hash: string): Promise<{ id: string; secondsSinceRotation: number } | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, EXTRACT(EPOCH FROM (now() - rotated_at))::float AS "secondsSinceRotation" FROM iam.sessions WHERE previous_hash = $1`, [hash]);
    return rows[0];
  }

  /** Rotate only if the presented token is still the current one (two simultaneous refreshes: one wins). */
  async rotateSession(id: string, oldHash: string, newHash: string): Promise<boolean> {
    const r = await this.pool.query(
      'UPDATE iam.sessions SET previous_hash = $2, refresh_hash = $3, rotated_at = now() WHERE id = $1 AND refresh_hash = $2', [id, oldHash, newHash]);
    return r.rowCount === 1;
  }

  async revokeSession(id: string, reason: string): Promise<void> {
    await this.pool.query('UPDATE iam.sessions SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL', [id, reason]);
  }

  async sessionActive(id: string, userId: string): Promise<boolean> {
    const { rows } = await this.pool.query(
      'SELECT 1 FROM iam.sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()', [id, userId]);
    return rows.length > 0;
  }

  // ---------- organisations
  async createOrganisation(sql: Sql, o: { type: string; legalName: string; tradingName?: string | null; registrationNumber?: string | null; district?: string | null; contactPhone?: string | null }): Promise<string> {
    const { rows } = await sql.query<{ id: string }>(
      `INSERT INTO iam.organisations (type, legal_name, trading_name, registration_number, district, contact_phone)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [o.type, o.legalName, o.tradingName ?? null, o.registrationNumber ?? null, o.district ?? null, o.contactPhone ?? null]);
    return rows[0]!.id;
  }

  async addMembership(sql: Sql, userId: string, organisationId: string, roleCode: string, status: 'invited' | 'active', invitedBy?: string | null): Promise<void> {
    await sql.query(
      `INSERT INTO iam.memberships (user_id, organisation_id, role_id, status, invited_by, joined_at)
       SELECT $1, $2, id, $4, $5, CASE WHEN $4 = 'active' THEN now() END FROM iam.roles WHERE code = $3 AND scope = 'organisation'
       ON CONFLICT (user_id, organisation_id) DO UPDATE SET role_id = EXCLUDED.role_id, status = EXCLUDED.status`,
      [userId, organisationId, roleCode, status, invitedBy ?? null]);
  }

  async openVerificationCase(sql: Sql, organisationId: string): Promise<void> {
    await sql.query(`INSERT INTO iam.verification_cases (organisation_id) VALUES ($1)`, [organisationId]);
  }

  async organisation(id: string): Promise<OrganisationRow | undefined> {
    const { rows } = await this.pool.query<OrganisationRow>(`SELECT ${ORG_COLS} FROM iam.organisations WHERE id = $1`, [id]);
    return rows[0];
  }

  /** Public numbers for the website: approved businesses by type. */
  async approvedCounts(): Promise<Record<string, number>> {
    const { rows } = await this.pool.query<{ type: string; n: number }>(`SELECT type, count(*)::int AS n FROM iam.organisations WHERE status = 'approved' GROUP BY type`);
    return Object.fromEntries(rows.map((r) => [r.type, r.n]));
  }

  async listOrganisations(filter: { status?: string; type?: string }): Promise<OrganisationRow[]> {
    const { rows } = await this.pool.query<OrganisationRow>(
      `SELECT ${ORG_COLS} FROM iam.organisations WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR type = $2)
        ORDER BY created_at LIMIT 200`, [filter.status ?? null, filter.type ?? null]);
    return rows;
  }

  async decideOrganisation(sql: Sql, id: string, decision: 'approve' | 'reject' | 'request_info' | 'suspend', reason: string, reviewerId: string): Promise<void> {
    const status = { approve: 'approved', reject: 'rejected', suspend: 'suspended', request_info: null }[decision];
    if (status) {
      await sql.query(
        `UPDATE iam.organisations SET status = $2, approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END,
                suspended_at = CASE WHEN $2 = 'suspended' THEN now() ELSE suspended_at END WHERE id = $1`, [id, status]);
    }
    await sql.query(
      `UPDATE iam.verification_cases SET status = $2, reviewer_user_id = $3, decision_reason = $4, decided_at = now()
        WHERE organisation_id = $1 AND status IN ('open','info_requested')`,
      [id, decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'info_requested', reviewerId, reason]);
  }

  async audit(sql: Sql, e: { actorUserId: string | null; organisationId?: string | null; action: string; targetType: string; targetId?: string | null; details?: object }): Promise<void> {
    await sql.query(
      `INSERT INTO iam.audit_entries (actor_user_id, acting_for_organisation_id, action, target_type, target_id, details) VALUES ($1,$2,$3,$4,$5,$6)`,
      [e.actorUserId, e.organisationId ?? null, e.action, e.targetType, e.targetId ?? null, JSON.stringify(e.details ?? {})]);
  }

  // ---------- accounts (D-100 – D-105)

  /** Create a full account (sign-up). Returns undefined if the phone or email is already used. */
  async createAccount(sql: Sql, a: NewAccount): Promise<string | undefined> {
    try {
      const { rows } = await sql.query<{ id: string }>(
        `INSERT INTO iam.users (display_name, surname, first_name, middle_name, gender, dob_ciphertext, dob_key_version, phone_e164, email, email_verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10 THEN now() END) RETURNING id`,
        [a.displayName, a.surname, a.firstName, a.middleName ?? null, a.gender, a.dobCiphertext, a.dobKeyVersion, a.phone ?? null, a.email ?? null, !!a.emailVerified]);
      if (a.phone) await sql.query(`INSERT INTO iam.auth_identities (user_id, provider, subject, verified_at) VALUES ($1, 'phone_otp', $2, now())`, [rows[0]!.id, a.phone]);
      return rows[0]!.id;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return undefined;
      throw err;
    }
  }

  async setNames(userId: string, n: { surname: string; firstName: string; middleName: string | null; displayName: string }): Promise<void> {
    await this.pool.query(`UPDATE iam.users SET surname = $2, first_name = $3, middle_name = $4, display_name = $5 WHERE id = $1 AND status = 'active'`,
      [userId, n.surname, n.firstName, n.middleName, n.displayName]);
  }

  /** Gender and date of birth are set once (identification, D-101); later changes go through SAZO staff. */
  async setIdentityOnce(userId: string, gender: 'male' | 'female', dobCiphertext: Buffer, dobKeyVersion: number): Promise<void> {
    await this.pool.query(
      `UPDATE iam.users SET gender = COALESCE(gender, $2),
              dob_ciphertext = COALESCE(dob_ciphertext, $3), dob_key_version = CASE WHEN dob_ciphertext IS NULL THEN $4 ELSE dob_key_version END
        WHERE id = $1 AND status = 'active'`, [userId, gender, dobCiphertext, dobKeyVersion]);
  }

  /** Date-of-birth values not yet on the current key (key rotation). */
  async dobsToReencrypt(currentVersion: number, limit: number): Promise<{ id: string; dobCiphertext: Buffer; dobKeyVersion: number }[]> {
    const { rows } = await this.pool.query(
      `SELECT id, dob_ciphertext AS "dobCiphertext", dob_key_version AS "dobKeyVersion" FROM iam.users
        WHERE dob_ciphertext IS NOT NULL AND dob_key_version <> $1 LIMIT $2`, [currentVersion, limit]);
    return rows;
  }

  async replaceDob(userId: string, oldVersion: number, dobCiphertext: Buffer, dobKeyVersion: number): Promise<void> {
    await this.pool.query(`UPDATE iam.users SET dob_ciphertext = $3, dob_key_version = $4 WHERE id = $1 AND dob_key_version = $2`, [userId, oldVersion, dobCiphertext, dobKeyVersion]);
  }

  /** False if another account already uses this email. */
  async setEmail(userId: string, email: string, verified: boolean): Promise<boolean> {
    try {
      await this.pool.query(`UPDATE iam.users SET email = $2, email_verified_at = CASE WHEN $3 THEN now() END WHERE id = $1`, [userId, email, verified]);
      return true;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return false;
      throw err;
    }
  }

  async markEmailVerified(userId: string, email: string): Promise<boolean> {
    const r = await this.pool.query(`UPDATE iam.users SET email_verified_at = now() WHERE id = $1 AND lower(email) = lower($2)`, [userId, email]);
    return r.rowCount === 1;
  }

  async password(userId: string): Promise<{ hash: string; strong: boolean } | undefined> {
    const { rows } = await this.pool.query<{ hash: string; strong: boolean }>(
      `SELECT secret_hash AS hash, strong FROM iam.auth_identities WHERE user_id = $1 AND provider = 'password'`, [userId]);
    return rows[0];
  }

  async setPassword(sql: Sql, userId: string, hash: string, strong: boolean): Promise<void> {
    await sql.query(
      `INSERT INTO iam.auth_identities (user_id, provider, subject, secret_hash, strong, verified_at) VALUES ($1::uuid, 'password', $4, $2, $3, now())
       ON CONFLICT (provider, subject) DO UPDATE SET secret_hash = EXCLUDED.secret_hash, strong = EXCLUDED.strong, updated_at = now()`, [userId, hash, strong, userId]);
  }

  async identities(userId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ provider: string }>(`SELECT provider FROM iam.auth_identities WHERE user_id = $1 AND subject NOT LIKE 'deleted:%'`, [userId]);
    return rows.map((r) => r.provider);
  }

  async userByGoogle(subject: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ userId: string }>(`SELECT user_id AS "userId" FROM iam.auth_identities WHERE provider = 'google' AND subject = $1`, [subject]);
    return rows[0]?.userId;
  }

  async linkGoogle(sql: Sql, userId: string, subject: string, email: string | null): Promise<void> {
    await sql.query(`INSERT INTO iam.auth_identities (user_id, provider, subject, email, verified_at) VALUES ($1, 'google', $2, $3, now()) ON CONFLICT (provider, subject) DO NOTHING`,
      [userId, subject, email]);
  }

  // email links
  async createEmailToken(userId: string, purpose: 'verify_email' | 'reset_password', email: string, tokenHash: string, ttlMinutes: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO iam.email_tokens (user_id, purpose, email, token_hash, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))`,
      [userId, purpose, email, tokenHash, ttlMinutes]);
  }

  async recentEmailTokens(email: string, purpose: 'verify_email' | 'reset_password', minutes: number): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM iam.email_tokens WHERE lower(email) = lower($1) AND purpose = $2 AND created_at > now() - make_interval(mins => $3)`, [email, purpose, minutes]);
    return rows[0]!.n;
  }

  /** Check a link without using it up (e.g. before checking the new password is acceptable). */
  async peekEmailToken(tokenHash: string, purpose: 'verify_email' | 'reset_password'): Promise<{ userId: string; email: string } | undefined> {
    const { rows } = await this.pool.query<{ userId: string; email: string }>(
      `SELECT user_id AS "userId", email FROM iam.email_tokens WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()`, [tokenHash, purpose]);
    return rows[0];
  }

  /** Use a link once: marks it used and returns who it was for, or undefined if wrong, used or expired. */
  async useEmailToken(tokenHash: string, purpose: 'verify_email' | 'reset_password'): Promise<{ userId: string; email: string } | undefined> {
    const { rows } = await this.pool.query<{ userId: string; email: string }>(
      `UPDATE iam.email_tokens SET used_at = now() WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id AS "userId", email`, [tokenHash, purpose]);
    return rows[0];
  }

  // log-in attempts (append-only)
  async recordLoginAttempt(a: { userId: string | null; identifierHash: Buffer | null; method: 'password' | 'phone_code' | 'google' | 'second_step' | 'app_handoff'; success: boolean; failureReason?: string; ip?: string | null; userAgent?: string | null }): Promise<void> {
    await this.pool.query(
      `INSERT INTO iam.login_attempts (user_id, identifier_hash, method, success, failure_reason, ip, user_agent) VALUES ($1,$2,$3,$4,$5,$6::inet,$7)`,
      [a.userId, a.identifierHash, a.method, a.success, a.failureReason ?? null, a.ip ?? null, a.userAgent?.slice(0, 300) ?? null]);
  }

  /** Failed password / second-step attempts since the last success, within the last `minutes`. */
  async recentFailures(userId: string, minutes: number): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM iam.login_attempts
        WHERE user_id = $1 AND NOT success AND method IN ('password', 'second_step') AND at > now() - make_interval(mins => $2)
          AND at > GREATEST(COALESCE((SELECT max(at) FROM iam.login_attempts WHERE user_id = $1 AND success), '-infinity'),
                            COALESCE((SELECT updated_at FROM iam.auth_identities WHERE user_id = $1 AND provider = 'password'), '-infinity'))`, [userId, minutes]);
    return rows[0]!.n;
  }

  // second step and trusted devices
  async createSecondStep(userId: string, channel: SecondStepChannel, method: 'password' | 'phone_code' | 'google', codeHmac: string | null, ttlMinutes: number): Promise<string> {
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO iam.second_step_challenges (user_id, channel, method, code_hmac, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5)) RETURNING id`,
      [userId, channel, method, codeHmac, ttlMinutes]);
    return rows[0]!.id;
  }

  async recentSecondSteps(userId: string, minutes: number): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM iam.second_step_challenges WHERE user_id = $1 AND channel IN ('sms', 'email') AND created_at > now() - make_interval(mins => $2)`, [userId, minutes]);
    return rows[0]!.n;
  }

  async secondStep(id: string): Promise<{ id: string; userId: string; channel: SecondStepChannel; codeHmac: string | null; attempts: number; method: string; ageSeconds: number } | undefined> {
    const { rows } = await this.pool.query(
      `SELECT id, user_id AS "userId", channel, code_hmac AS "codeHmac", attempts, method,
              extract(epoch FROM now() - created_at)::int AS "ageSeconds" FROM iam.second_step_challenges
        WHERE id = $1 AND consumed_at IS NULL AND expires_at > now()`, [id]);
    return rows[0];
  }

  /** Close a second step that a newer code replaced (a resend): only the newest code works. */
  async closeSecondStep(id: string): Promise<void> {
    await this.pool.query(`UPDATE iam.second_step_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL`, [id]);
  }

  async secondStepAttempt(id: string, success: boolean): Promise<void> {
    await this.pool.query(`UPDATE iam.second_step_challenges SET attempts = attempts + 1, consumed_at = CASE WHEN $2 THEN now() END WHERE id = $1`, [id, success]);
  }

  async trustDevice(userId: string, tokenHash: string, userAgent: string | undefined, days: number): Promise<void> {
    await this.pool.query(`INSERT INTO iam.trusted_devices (user_id, token_hash, user_agent, expires_at) VALUES ($1,$2,$3, now() + make_interval(days => $4))`,
      [userId, tokenHash, userAgent?.slice(0, 300) ?? null, days]);
  }

  async isTrustedDevice(userId: string, tokenHash: string): Promise<boolean> {
    const r = await this.pool.query(`UPDATE iam.trusted_devices SET last_used_at = now() WHERE user_id = $1 AND token_hash = $2 AND revoked_at IS NULL AND expires_at > now()`, [userId, tokenHash]);
    return r.rowCount === 1;
  }

  async forgetDevices(userId: string): Promise<void> {
    await this.pool.query(`UPDATE iam.trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
  }

  // ---------- authenticator app and backup codes (D-145)

  async authenticator(userId: string): Promise<{ secretCiphertext: Buffer; keyVersion: number; confirmed: boolean; lastStep: number | null } | undefined> {
    const { rows } = await this.pool.query(
      `SELECT secret_ciphertext AS "secretCiphertext", key_version AS "keyVersion", confirmed_at IS NOT NULL AS confirmed, last_step::float8 AS "lastStep"
         FROM iam.authenticators WHERE user_id = $1`, [userId]);
    return rows[0];
  }

  /** Start (or restart) setting up: a new key that is not confirmed yet. Never replaces a confirmed one. */
  async pendingAuthenticator(userId: string, secretCiphertext: Buffer, keyVersion: number): Promise<boolean> {
    const r = await this.pool.query(
      `INSERT INTO iam.authenticators (user_id, secret_ciphertext, key_version) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext, key_version = EXCLUDED.key_version, created_at = now(), last_step = NULL
        WHERE iam.authenticators.confirmed_at IS NULL`, [userId, secretCiphertext, keyVersion]);
    return r.rowCount === 1;
  }

  /** Confirm the app and store new backup codes, in one go. False if it was confirmed meanwhile. */
  async confirmAuthenticator(userId: string, step: number, backupHmacs: string[]): Promise<boolean> {
    return withTx(this.pool, async (tx) => {
      const r = await tx.query(`UPDATE iam.authenticators SET confirmed_at = now(), last_step = $2 WHERE user_id = $1 AND confirmed_at IS NULL`, [userId, step]);
      if (r.rowCount !== 1) return false;
      await tx.query(`DELETE FROM iam.backup_codes WHERE user_id = $1`, [userId]);
      for (const h of backupHmacs) await tx.query(`INSERT INTO iam.backup_codes (user_id, code_hmac) VALUES ($1, $2)`, [userId, h]);
      return true;
    });
  }

  /** Use a 30-second window once: false if this window (or a later one) was already used. */
  async useTotpStep(userId: string, step: number): Promise<boolean> {
    const r = await this.pool.query(
      `UPDATE iam.authenticators SET last_step = $2 WHERE user_id = $1 AND confirmed_at IS NOT NULL AND (last_step IS NULL OR last_step < $2)`, [userId, step]);
    return r.rowCount === 1;
  }

  async useBackupCode(userId: string, codeHmac: string): Promise<boolean> {
    const r = await this.pool.query(
      `UPDATE iam.backup_codes SET used_at = now()
        WHERE id = (SELECT id FROM iam.backup_codes WHERE user_id = $1 AND code_hmac = $2 AND used_at IS NULL LIMIT 1 FOR UPDATE)`, [userId, codeHmac]);
    return r.rowCount === 1;
  }

  async backupCodesLeft(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM iam.backup_codes WHERE user_id = $1 AND used_at IS NULL`, [userId]);
    return rows[0]!.n;
  }

  /** A super admin clears someone's app: they set up a new one at their next log-in. */
  async removeAuthenticator(userId: string): Promise<boolean> {
    return withTx(this.pool, async (tx) => {
      const r = await tx.query(`DELETE FROM iam.authenticators WHERE user_id = $1`, [userId]);
      await tx.query(`DELETE FROM iam.backup_codes WHERE user_id = $1`, [userId]);
      return (r.rowCount ?? 0) > 0;
    });
  }
}
