import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { INITIAL_PASSWORD_FILE, ensureDefaultOwner } from "./accounts/initialOwner.js";
import { signAccessToken, verifyAccessToken, type AccessClaims } from "./accounts/jwt.js";
import { hashPassword, verifyPassword } from "./accounts/password.js";
import { loadOrCreateSigningKey } from "./accounts/signingKey.js";
import { mayDoHumanOnly } from "./permissions.js";
import { USER_NAME_PATTERN, openAccountsStore, type AccountsStore, type SessionKind, type UserRow } from "./accounts/store.js";

export interface AuthenticatedUser { user: UserRow; claims: AccessClaims }

type Refused = { ok: false; code: "login-failed" } | { ok: false; code: "login-throttled"; retryAfterSec: number };
export type LoginResult = { ok: true; token: string; csrf: string; user: UserRow } | Refused;
export type PasswordChangeResult = { ok: true } | Refused;
/** CLI v2 spec §15.3: a person token -- its own `cli` session, of the Web session's length, never refreshed. */
export type PersonLoginResult = { ok: true; token: string; sid: string; user: UserRow; expiresAt: number } | Refused;

export interface PanelAuth {
  /** For criteria only (as `store.db` is): production code goes through the methods. */
  readonly store: AccountsStore;
  readonly sessionDays: number;
  /** The panel's one clock (PanelOptions.now), read by the routes so a criterion can move time. */
  nowMs(): number;
  login(name: string, password: string, nowMs: number): Promise<LoginResult>;
  /** A browser session's token (the Web cookie); a person token is not one. */
  authenticate(token: string | undefined, nowMs: number): AuthenticatedUser | null;
  /** CLI v2 spec §15.3: `orca login`, over the control socket; the same password check and per-name throttle as login. */
  personLogin(name: string, password: string, nowMs: number): Promise<PersonLoginResult>;
  /** The token-minting half of personLogin, for an account already checked (CLI browser login spec §6: the collect). */
  issuePersonToken(user: UserRow, nowMs: number): { token: string; sid: string; user: UserRow; expiresAt: number };
  /**
   * CLI browser login spec §6.5-§6.6: the account as it stands now, if it may approve a CLI login -- it exists, is not
   * disabled, and may do human-only actions (an owner); else null.
   */
  cliLoginApprover(userId: string): UserRow | null;
  /** A live person token (x-orca-person-token), or null; a browser session's token is not one. */
  authenticatePerson(token: string, nowMs: number): AuthenticatedUser | null;
  /** A token with a new exp and the same sid; refuses (`login-required`) a session no longer active. */
  refresh(current: AuthenticatedUser, nowMs: number): string;
  /**
   * `login-failed` on a wrong current password, counted against the same per-name throttle as login; the store's refusal
   * (`password-too-short`) is thrown. A change revokes every other session of the user and keeps the current one.
   */
  changePassword(current: AuthenticatedUser, currentPassword: string, next: string, nowMs: number): Promise<PasswordChangeResult>;
  logout(sid: string, nowMs: number): void;
  close(): void;
}

/** D13: 5 consecutive failures for a name, then min(2^(n-5), 300) seconds of 429. */
const THROTTLE_AFTER = 5;
const THROTTLE_MAX_SEC = 300;
/**
 * The throttle is memory an unauthenticated client can write to, so it is bounded: an entry past its `until` and idle
 * for `idleMs` is dropped, and beyond `maxEntries` the least recently failed name goes first.
 */
export const THROTTLE_LIMITS = { maxEntries: 10_000, idleMs: 15 * 60_000 };
/** Verified against when the name is unknown or disabled, so the answer's timing does not say which names exist. */
let dummyHash: string | null = null;

/** Spec §3.3: the token's exp, in seconds, for a token minted at `nowMs`. */
export function expiryOf(nowMs: number, sessionDays: number): { iat: number; exp: number } {
  const iat = Math.floor(nowMs / 1000);
  return { iat, exp: iat + sessionDays * 86_400 };
}

/**
 * Accounts spec §3.2-§3.3 (D1, D2, D13): the panel's accounts, opened once per panel from `<control root>`. Creates the
 * default owner on a store with no user. Roles are read from the user row on every request (a role change applies at
 * once), never from the token's claim.
 */
export function createPanelAuth(input: {
  root: string; by: string; sessionDays: number; log: (line: string) => void; nowMs: () => number;
  /** For criteria only: smaller bounds than THROTTLE_LIMITS. */
  throttleLimits?: { maxEntries: number; idleMs: number };
}): PanelAuth {
  const key = loadOrCreateSigningKey(input.root);
  const store = openAccountsStore(input.root);
  try {
    ensureDefaultOwner(store, input.root, input.by, input.log, input.nowMs());
    dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  } catch (error) { store.close(); throw error; }
  const days = input.sessionDays;
  const limits = input.throttleLimits ?? THROTTLE_LIMITS;
  // Insertion order is failure order: a failure re-inserts its name, so the first key is the least recently failed.
  const throttle = new Map<string, { failures: number; until: number; last: number }>();
  const throttled = (name: string, nowMs: number): Refused | null => {
    const entry = throttle.get(name);
    return entry !== undefined && entry.failures >= THROTTLE_AFTER && nowMs < entry.until
      ? { ok: false, code: "login-throttled", retryAfterSec: Math.ceil((entry.until - nowMs) / 1000) }
      : null;
  };
  const failed = (name: string, nowMs: number): Refused => {
    for (const [key, entry] of throttle) if (nowMs >= entry.until && nowMs - entry.last >= limits.idleMs) throttle.delete(key);
    const failures = (throttle.get(name)?.failures ?? 0) + 1;
    const until = failures >= THROTTLE_AFTER ? nowMs + Math.min(2 ** (failures - THROTTLE_AFTER), THROTTLE_MAX_SEC) * 1000 : 0;
    throttle.delete(name);
    while (throttle.size >= limits.maxEntries) throttle.delete(throttle.keys().next().value!);
    throttle.set(name, { failures, until, last: nowMs });
    // One summary row per streak (D13), not one per attempt.
    if (failures === THROTTLE_AFTER) store.appendSecurityEvent("login-failed", { name, failures }, nowMs);
    return { ok: false, code: "login-failed" };
  };

  const mint = (user: UserRow, sid: string, nowMs: number): { token: string; exp: number } => {
    const { iat, exp } = expiryOf(nowMs, days);
    return { token: signAccessToken(key, { sub: user.id, roles: user.roles, sid, iat, exp }), exp };
  };

  /** The row a password was verified against still stands: same account, same password, not disabled. */
  const unchanged = (verified: UserRow & { passwordHash: string }, now: ReturnType<AccountsStore["findByName"]>): boolean =>
    now !== null && now.id === verified.id && now.passwordHash === verified.passwordHash && now.disabledAt === null;

  /** The password check login and personLogin share: the name pattern, the throttle, scrypt against a dummy for an unknown name. */
  const credentials = async (name: string, password: string, nowMs: number): Promise<{ ok: true; user: UserRow } | Refused> => {
    // A name no user can have is refused before the throttle and before scrypt: it reveals nothing and costs nothing.
    if (!USER_NAME_PATTERN.test(name)) return { ok: false, code: "login-failed" };
    const refused = throttled(name, nowMs);
    if (refused !== null) return refused;
    const found = store.findByName(name);
    const usable = found !== null && found.disabledAt === null;
    const verified = await verifyPassword(password, usable ? found.passwordHash : dummyHash!);
    // The check yields the event loop (#644 R9-10): concurrent guesses may have tripped the throttle, and the account may
    // have been disabled or its password changed, while this one was hashing. Decide on the state as it is now.
    const late = throttled(name, nowMs);
    if (late !== null) return late;
    const now = store.findByName(name);
    if (!usable || !verified || !unchanged(found, now)) return failed(name, nowMs);
    throttle.delete(name);
    const { passwordHash: _hash, ...user } = now!;
    return { ok: true, user };
  };
  const authenticateKind = (token: string | undefined, nowMs: number, kind: SessionKind): AuthenticatedUser | null => {
    if (token === undefined || token.length === 0) return null;
    const claims = verifyAccessToken(key, token, Math.floor(nowMs / 1000));
    if (claims === null || !store.sessionActive(claims.sid, claims.sub, nowMs, kind)) return null;
    const user = store.findById(claims.sub);
    return user === null ? null : { user, claims };
  };

  const issuePersonToken = (user: UserRow, nowMs: number): { token: string; sid: string; user: UserRow; expiresAt: number } => {
    const { exp } = expiryOf(nowMs, days);
    const sid = store.createSession(user.id, nowMs, exp * 1000, "cli");
    return { token: mint(user, sid, nowMs).token, sid, user, expiresAt: exp * 1000 };
  };

  return {
    store,
    sessionDays: days,
    nowMs: input.nowMs,
    async login(name, password, nowMs) {
      const checked = await credentials(name, password, nowMs);
      if (!checked.ok) return checked;
      const user = checked.user;
      const { exp } = expiryOf(nowMs, days);
      const sid = store.createSession(user.id, nowMs, exp * 1000);
      return { ok: true, token: mint(user, sid, nowMs).token, csrf: randomBytes(32).toString("base64url"), user };
    },
    async personLogin(name, password, nowMs) {
      const checked = await credentials(name, password, nowMs);
      if (!checked.ok) return checked;
      return { ok: true, ...issuePersonToken(checked.user, nowMs) };
    },
    issuePersonToken,
    cliLoginApprover(userId) {
      const user = store.findById(userId);
      return user !== null && user.disabledAt === null && mayDoHumanOnly({ kind: "user", userId: user.id, name: user.name, roles: user.roles }) ? user : null;
    },
    authenticatePerson(token, nowMs) { return authenticateKind(token, nowMs, "cli"); },
    authenticate(token, nowMs) { return authenticateKind(token, nowMs, "browser"); },
    refresh(current, nowMs) {
      const { token, exp } = mint(current.user, current.claims.sid, nowMs);
      store.extendSession(current.claims.sid, nowMs, exp * 1000);
      return token;
    },
    async changePassword(current, currentPassword, next, nowMs) {
      const name = current.user.name;
      const refused = throttled(name, nowMs);
      if (refused !== null) return refused;
      const found = store.findByName(name);
      if (found === null || found.id !== current.user.id) return failed(name, nowMs);
      const verified = await verifyPassword(currentPassword, found.passwordHash);
      // As in credentials: decide on the state after the check yielded -- concurrent wrong passwords trip the throttle,
      // and two concurrent changes with the same current password cannot both pass.
      const late = throttled(name, nowMs);
      if (late !== null) return late;
      if (!verified || !unchanged(found, store.findByName(name))) return failed(name, nowMs);
      throttle.delete(name);
      store.setPassword(current.user.id, next, nowMs, `user:${current.user.id}`);
      // Human ruling 2026-10-08 (over the Task 3 controller ruling that kept this session): a changed password ends every
      // session of the user, this one too, so the change is always followed by a login with the new password.
      store.revokeUserSessions(current.user.id, nowMs);
      // Spec §3.2: the forced change consumes the initial password; its file goes with it.
      if (found.mustChangePassword) rmSync(join(input.root, INITIAL_PASSWORD_FILE), { force: true });
      return { ok: true };
    },
    logout(sid, nowMs) {
      store.revokeSession(sid, nowMs);
    },
    close: () => store.close(),
  };
}
