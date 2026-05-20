import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
// fixing by agent reviewer
import fs from 'fs';

dotenv.config();

const app = express();
const port = process.env.PORT || 4000;
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';

app.use(cors({ origin: corsOrigin, credentials: true }));
// fixing by agent reviewer
// app.use(express.json());
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // fixing by agent reviewer
  // ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
  ssl: process.env.DATABASE_SSL === 'true'
    ? process.env.RDS_CA_PATH
      ? { ca: fs.readFileSync(process.env.RDS_CA_PATH).toString() }
      : { rejectUnauthorized: false }
    : false,
});

// ── Schema ────────────────────────────────────────────────────────────
async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    -- fixing by agent reviewer
    -- CREATE TABLE IF NOT EXISTS notes (
    --   id SERIAL PRIMARY KEY,
    --   title TEXT NOT NULL,
    --   body TEXT DEFAULT '',
    --   created_at TIMESTAMPTZ DEFAULT NOW()
    -- );
    CREATE TABLE IF NOT EXISTS notes (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT DEFAULT '',
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  // fixing by agent reviewer
  // await pool.query(`
  //   ALTER TABLE notes ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id);
  // `);
  await pool.query(`
    ALTER TABLE notes ADD COLUMN IF NOT EXISTS user_id INTEGER NOT NULL REFERENCES users(id);
  `);
}

// ── Auth helpers ─────────────────────────────────────────────────────
function generateToken(user) {
  return jwt.sign(
    { userId: user.id, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function setTokenCookie(res, token) {
  res.cookie('token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

// ── Auth middleware ───────────────────────────────────────────────────
function authenticate(req, res, next) {
  const token = req.cookies?.token;
  if (!token) {
    return res.status(401).json({ message: 'Not authenticated' });
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = payload.userId;
    req.userEmail = payload.email;
    next();
  } catch {
    res.clearCookie('token', { path: '/' });
    return res.status(401).json({ message: 'Invalid or expired token' });
  }
}

// ── Auth routes ──────────────────────────────────────────────────────
app.post('/api/register', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }
  // fixing by agent reviewer
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({ message: 'Invalid email format' });
  }
  if (password.length < 6) {
    return res.status(400).json({ message: 'Password must be at least 6 characters' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
      [email, passwordHash]
    );
    const user = rows[0];
    const token = generateToken(user);
    setTokenCookie(res, token);
    res.status(201).json({ user: { id: user.id, email: user.email } });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ message: 'Email already registered' });
    }
    // fixing by agent reviewer
    // res.status(500).json({ message: 'Registration failed', error: err.message });
    console.error('Registration failed:', err);
    res.status(500).json({ message: 'Registration failed' });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }

  try {
    const { rows } = await pool.query('SELECT id, email, password_hash FROM users WHERE email = $1', [email]);
    if (rows.length === 0) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }
    const token = generateToken(user);
    setTokenCookie(res, token);
    res.json({ user: { id: user.id, email: user.email } });
  } catch (err) {
    // fixing by agent reviewer
    // res.status(500).json({ message: 'Login failed', error: err.message });
    console.error('Login failed:', err);
    res.status(500).json({ message: 'Login failed' });
  }
});

app.post('/api/logout', (_req, res) => {
  res.clearCookie('token', { path: '/' });
  res.json({ message: 'Logged out' });
});

app.get('/api/me', authenticate, (req, res) => {
  res.json({ user: { id: req.userId, email: req.userEmail } });
});

// ── Health check (public) ────────────────────────────────────────────
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  } catch (err) {
    // fixing by agent reviewer
    // res.status(500).json({ status: 'error', message: err.message });
    console.error('Health check failed:', err);
    res.status(500).json({ status: 'error', message: 'Database connectivity check failed' });
  }
});

// ── Notes routes (authenticated, user-scoped) ────────────────────────
app.get('/api/notes', authenticate, async (req, res) => {
  try {
    const search = req.query.search?.trim();
    let query;
    let params;

    if (search) {
      // fixing by agent reviewer
      // query = `SELECT id AS "_id", title, body, created_at AS "createdAt"
      //          FROM notes WHERE user_id = $1 AND (title ILIKE $2 OR body ILIKE $2)
      //          ORDER BY created_at DESC`;
      query = `SELECT id AS "_id", title, body, created_at AS "createdAt"
               FROM notes WHERE user_id = $1 AND (title ILIKE $2 ESCAPE '\\' OR body ILIKE $2 ESCAPE '\\')
               ORDER BY created_at DESC`;
      // fixing by agent reviewer
      // params = [req.userId, `%${search}%`];
      const escapedSearch = search.replace(/[%_\\]/g, '\\$&');
      params = [req.userId, `%${escapedSearch}%`];
    } else {
      query = `SELECT id AS "_id", title, body, created_at AS "createdAt"
               FROM notes WHERE user_id = $1
               ORDER BY created_at DESC`;
      params = [req.userId];
    }

    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (err) {
    // fixing by agent reviewer
    // res.status(500).json({ message: 'Failed to list notes', error: err.message });
    console.error('Failed to list notes:', err);
    res.status(500).json({ message: 'Failed to list notes' });
  }
});

app.post('/api/notes', authenticate, async (req, res) => {
  const { title, body = '' } = req.body || {};
  if (!title) return res.status(400).json({ message: 'Title is required' });

  try {
    const { rows } = await pool.query(
      'INSERT INTO notes (title, body, user_id) VALUES ($1, $2, $3) RETURNING id AS "_id", title, body, created_at AS "createdAt"',
      [title, body, req.userId]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    // fixing by agent reviewer
    // res.status(500).json({ message: 'Failed to create note', error: err.message });
    console.error('Failed to create note:', err);
    res.status(500).json({ message: 'Failed to create note' });
  }
});

app.delete('/api/notes/:id', authenticate, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ message: 'Invalid id' });

  try {
    await pool.query('DELETE FROM notes WHERE id = $1 AND user_id = $2', [id, req.userId]);
    res.status(204).send();
  } catch (err) {
    // fixing by agent reviewer
    // res.status(500).json({ message: 'Failed to delete note', error: err.message });
    console.error('Failed to delete note:', err);
    res.status(500).json({ message: 'Failed to delete note' });
  }
});

// ── Start ─────────────────────────────────────────────────────────────
async function start() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is required');
    process.exit(1);
  }

  try {
    await ensureTables();
    console.log('Connected to Postgres');

    app.listen(port, () => {
      console.log(`API listening on port ${port}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err.message);
    process.exit(1);
  }
}

start();
