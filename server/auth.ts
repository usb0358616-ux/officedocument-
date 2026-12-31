import crypto from 'node:crypto';
import type {Request, Response, NextFunction} from 'express';
import {getDb, newId, nowIso, DEVICE_NAME, writeAuditLog} from './db.ts';

export type UserRole = 'admin' | 'data_entry' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: number;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
  } catch {
    return false;
  }
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function createToken(user: AuthUser): string {
  const payload = {
    sub: user.id,
    username: user.username,
    role: user.role,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): AuthUser | null {
  if (!token || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(base64UrlDecode(encoded)) as {sub: string; exp: number};
    if (!payload.sub || Date.now() > payload.exp) return null;
    const db = getDb();
    const row = db
      .prepare('SELECT id, username, full_name, role, is_active FROM users WHERE id = ?')
      .get(payload.sub) as AuthUser | undefined;
    if (!row || !row.is_active) return null;
    return row;
  } catch {
    return null;
  }
}

export function needsInitialSetup(): boolean {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get() as {c: number};
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  return row.c === 0 && !envPass;
}

export function verifyEnvAdminPasscode(password: string): AuthUser | null {
  const envPass = (process.env.ADMIN_PASSCODE || '').trim();
  if (!envPass) return null;
  const a = Buffer.from(password);
  const b = Buffer.from(envPass);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const db = getDb();
  let admin = db
    .prepare("SELECT id, username, full_name, role, is_active FROM users WHERE username = 'admin'")
    .get() as AuthUser | undefined;
  if (!admin) {
    const ts = nowIso();
    const id = newId();
    db.prepare(`
      INSERT INTO users (id, username, full_name, password_hash, role, is_active, created_at, updated_at, device_name, version)
      VALUES (?, 'admin', 'مدير النظام', ?, 'admin', 1, ?, ?, ?, 1)
    `).run(id, hashPassword(envPass), ts, ts, DEVICE_NAME);
    admin = {id, username: 'admin', full_name: 'مدير النظام', role: 'admin', is_active: 1};
    writeAuditLog(id, 'admin', 'setup', 'users', id, 'إنشاء حساب المدير عبر متغير البيئة');
  }
  return admin;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken.trim();
  const user = verifyToken(token);
  if (!user) {
    res.status(401).json({error: 'يرجى تسجيل الدخول للمتابعة'});
    return;
  }
  req.user = user;
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({error: 'يرجى تسجيل الدخول'});
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({error: 'لا تملك الصلاحية الكافية لتنفيذ هذا الإجراء'});
      return;
    }
    next();
  };
}
