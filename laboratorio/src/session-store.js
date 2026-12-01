// Store de sesiones en la misma base SQLite, para que no se pierdan al reiniciar
const session = require('express-session');
const { db } = require('./db');

class SQLiteStore extends session.Store {
  constructor() {
    super();
    this.qGet = db.prepare('SELECT data, expira FROM sesiones WHERE sid = ?');
    this.qSet = db.prepare('INSERT INTO sesiones (sid, data, expira) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expira = excluded.expira');
    this.qDel = db.prepare('DELETE FROM sesiones WHERE sid = ?');
    this.qTouch = db.prepare('UPDATE sesiones SET expira = ? WHERE sid = ?');
    this.qClean = db.prepare('DELETE FROM sesiones WHERE expira < ?');
    setInterval(() => this.qClean.run(Date.now()), 60 * 60 * 1000).unref();
  }
  expiry(sess) {
    const max = sess?.cookie?.maxAge ?? 1000 * 60 * 60 * 24 * 30;
    return Date.now() + max;
  }
  get(sid, cb) {
    try {
      const row = this.qGet.get(sid);
      if (!row || row.expira < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.data));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try { this.qSet.run(sid, JSON.stringify(sess), this.expiry(sess)); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.qDel.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) {
    try { this.qTouch.run(this.expiry(sess), sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
}

module.exports = SQLiteStore;
