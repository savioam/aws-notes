import { useCallback, useEffect, useMemo, useState } from 'react';

const defaultApiUrl = 'http://localhost:4000/api';

export default function App() {
  // ── Auth state ─────────────────────────────────────────────────────
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');

  // ── Notes state ────────────────────────────────────────────────────
  const [notes, setNotes] = useState([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const apiUrl = useMemo(
    () => import.meta.env.VITE_API_URL?.replace(/\/$/, '') || defaultApiUrl,
    []
  );

  // ── Helpers ────────────────────────────────────────────────────────
  const apiFetch = useCallback(
    async (path, options = {}) => {
      const res = await fetch(`${apiUrl}${path}`, {
        ...options,
        credentials: 'include',
        headers: { ...options.headers },
      });
      if (res.status === 401) {
        setUser(null);
        throw new Error('Session expired');
      }
      return res;
    },
    [apiUrl]
  );

  // ── Check session on mount ─────────────────────────────────────────
  useEffect(() => {
    fetch(`${apiUrl}/me`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => setUser(data.user))
      .catch(() => setUser(null))
      .finally(() => setAuthLoading(false));
  }, [apiUrl]);

  // ── Auth handlers ──────────────────────────────────────────────────
  async function handleAuth(e) {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'register' ? '/register' : '/login';
    try {
      const res = await fetch(`${apiUrl}${endpoint}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Auth failed');
      setUser(data.user);
      setEmail('');
      setPassword('');
    } catch (err) {
      setAuthError(err.message);
    }
  }

  async function logout() {
    await fetch(`${apiUrl}/logout`, { method: 'POST', credentials: 'include' });
    setUser(null);
    setNotes([]);
    setSearch('');
  }

  // ── Notes handlers ─────────────────────────────────────────────────
  const fetchNotes = useCallback(
    async (searchTerm) => {
      try {
        setLoading(true);
        setError('');
        const q = searchTerm?.trim();
        const qs = q ? `?search=${encodeURIComponent(q)}` : '';
        const res = await apiFetch(`/notes${qs}`);
        const data = await res.json();
        setNotes(data);
      } catch (err) {
        if (err.message !== 'Session expired') setError('Could not load notes');
      } finally {
        setLoading(false);
      }
    },
    [apiFetch]
  );

  useEffect(() => {
    if (user) fetchNotes(search);
  }, [user]);

  async function addNote(e) {
    e.preventDefault();
    if (!title.trim()) return setError('Title is required');
    try {
      setError('');
      const res = await apiFetch('/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), body }),
      });
      if (!res.ok) throw new Error('Failed to save note');
      setTitle('');
      setBody('');
      await fetchNotes(search);
    } catch (err) {
      if (err.message !== 'Session expired') setError('Failed to save note');
    }
  }

  async function deleteNote(id) {
    try {
      await apiFetch(`/notes/${id}`, { method: 'DELETE' });
      await fetchNotes(search);
    } catch (err) {
      if (err.message !== 'Session expired') setError('Failed to delete note');
    }
  }

  function handleSearch(e) {
    e.preventDefault();
    fetchNotes(search);
  }

  // ── Loading state ──────────────────────────────────────────────────
  if (authLoading) {
    return (
      <main className="page">
        <p className="muted">Checking session...</p>
      </main>
    );
  }

  // ── Auth form (not logged in) ─────────────────────────────────────
  if (!user) {
    return (
      <main className="page">
        <header>
          <div>
            <p className="eyebrow">MERN &bull; AWS</p>
            <h1>Notes on the Cloud</h1>
            <p className="subhead">
              Simple notes app deployed with React, Express, and Postgres on AWS.
            </p>
          </div>
        </header>

        <section className="card">
          <h2>{authMode === 'login' ? 'Log in' : 'Create account'}</h2>
          <form onSubmit={handleAuth}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 6 characters"
                required
                minLength={6}
              />
            </div>
            {authError && <p className="error">{authError}</p>}
            <div className="actions">
              <button type="submit">
                {authMode === 'login' ? 'Log in' : 'Register'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  setAuthMode(authMode === 'login' ? 'register' : 'login');
                  setAuthError('');
                }}
              >
                {authMode === 'login'
                  ? 'Need an account? Register'
                  : 'Already have an account? Log in'}
              </button>
            </div>
          </form>
        </section>
      </main>
    );
  }

  // ── Notes app (logged in) ─────────────────────────────────────────
  return (
    <main className="page">
      <header>
        <div>
          <p className="eyebrow">MERN &bull; AWS</p>
          <h1>Notes on the Cloud</h1>
          <p className="subhead">
            Logged in as <strong>{user?.email}</strong>
          </p>
        </div>
        <button className="ghost" onClick={logout}>
          Log out
        </button>
      </header>

      <section className="card">
        <form onSubmit={addNote}>
          <div className="field">
            <label htmlFor="title">Title</label>
            <input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Take deployment notes..."
              required
            />
          </div>
          <div className="field">
            <label htmlFor="body">Body</label>
            <textarea
              id="body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="What changed, links, or commands..."
              rows={4}
            />
          </div>
          <div className="actions">
            <button type="submit">Save note</button>
            <button type="button" className="ghost" onClick={() => fetchNotes(search)}>
              Refresh
            </button>
          </div>
        </form>
      </section>

      <section className="list card">
        <div className="list-head">
          <h2>Your notes</h2>
          {loading && <span className="badge">Loading...</span>}
          {error && <span className="error">{error}</span>}
        </div>

        <form className="search-bar" onSubmit={handleSearch}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search notes..."
          />
          <button type="submit">Search</button>
          {search && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setSearch('');
                fetchNotes('');
              }}
            >
              Clear
            </button>
          )}
        </form>

        {notes.length === 0 && !loading ? (
          <p className="muted">
            {search ? 'No notes match your search.' : 'No notes yet. Add one above.'}
          </p>
        ) : (
          <ul>
            {notes.map((note) => (
              <li key={note._id}>
                <div>
                  <h3>{note.title}</h3>
                  {note.body && <p>{note.body}</p>}
                  <p className="meta">
                    {new Date(note.createdAt).toLocaleString()}
                  </p>
                </div>
                <button className="ghost" onClick={() => deleteNote(note._id)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
