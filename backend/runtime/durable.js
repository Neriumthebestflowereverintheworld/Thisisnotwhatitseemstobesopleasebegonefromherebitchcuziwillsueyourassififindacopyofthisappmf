/**
 * Durable Objects on plain Node: one class instance per name, serialized
 * requests, sqlite-backed storage and alarms, and the Workers hibernation
 * WebSocket surface (`WebSocketPair`, `state.acceptWebSocket`,
 * `webSocketMessage`/`webSocketClose`) bridged to a real `ws` server socket by
 * server.js.
 */

export class DoSocket {
  /** The half the worker code holds: send/close proxy to the real socket. */
  constructor() {
    this.__real = null;
    this.__messageHandlers = [];
    this.__closeHandlers = [];
  }

  send(data) {
    if (!this.__real) throw new Error("socket is not open");
    this.__real.send(data);
  }

  close(code, reason) {
    try {
      this.__real?.close(code ?? 1000, String(reason ?? ""));
    } catch {
      // already closing
    }
  }

  addEventListener(type, handler) {
    if (type === "message") this.__messageHandlers.push(handler);
    if (type === "close") this.__closeHandlers.push(handler);
  }

  /* internal — called by server.js when the real socket delivers */
  __emitMessage(text) {
    for (const handler of [...this.__messageHandlers]) handler({ data: text });
  }

  __emitClose(code, reason) {
    this.__real = null;
    for (const handler of [...this.__closeHandlers]) {
      handler({ code, reason });
    }
  }
}

export class WebSocketPair {
  constructor() {
    this[0] = new DoSocket();
    this[1] = { __acceptedPair: true };
    this[0].__pair = this;
    this[1].__pair = this;
  }
}

const ALARM_CHECK_MS = 5000;

export function makeDoNamespace(db, className, Cls, makeEnv) {
  const instances = new Map();

  // Alarms survive restarts: every few seconds, wake anything due.
  setInterval(() => {
    const due = db
      .prepare("SELECT name, due FROM do_alarms WHERE due <= ?")
      .all(Date.now());
    for (const row of due) {
      const instance = getInstance(String(row.name));
      void instance.runAlarm();
    }
  }, ALARM_CHECK_MS).unref();

  function getInstance(id) {
    let instance = instances.get(id);
    if (!instance) {
      instance = new DoInstance(db, id, Cls, makeEnv());
      instances.set(id, instance);
      const alarm = db
        .prepare("SELECT due FROM do_alarms WHERE name = ?")
        .get(id);
      if (alarm) instance.scheduleAlarm(Number(alarm.due));
    }
    return instance;
  }

  return {
    idFromName: (name) => `${className}:${name}`,
    idFromString: (id) => id,
    get(id) {
      const instance = getInstance(String(id));
      return {
        fetch: (request) => instance.run("fetch", [request]),
      };
    },
  };
}

class DoInstance {
  constructor(db, id, Cls, env) {
    this.db = db;
    this.id = id;
    this.sockets = [];
    this.queue = Promise.resolve();
    this.alarmTimer = null;
    this.impl = new Cls(new DoState(db, id, this), env);
  }

  /** Workers run one handler per object at a time — serialize here too. */
  run(method, args) {
    const call = this.impl[method];
    const promise = this.queue.then(() =>
      call ? call.apply(this.impl, args) : undefined,
    );
    this.queue = promise.then(
      () => undefined,
      (error) => {
        console.error(`do ${this.id} ${method} failed:`, error);
      },
    );
    return promise;
  }

  async runAlarm() {
    // Fire at most once per stored alarm; the handler re-arms if needed.
    const cleared = this.db
      .prepare("DELETE FROM do_alarms WHERE name = ? AND due <= ?")
      .run(this.id, Date.now());
    if (Number(cleared.changes) === 0) return;
    await this.run("alarm", []);
  }

  scheduleAlarm(due) {
    if (this.alarmTimer) clearTimeout(this.alarmTimer);
    this.alarmTimer = setTimeout(() => void this.runAlarm(), Math.max(0, due - Date.now()));
    this.alarmTimer.unref();
  }
}

class DoState {
  constructor(db, id, instance) {
    this.db = db;
    this.id = id;
    this.__instance = instance;
    this.storage = {
      get: async (key) => {
        const row = this.db
          .prepare("SELECT value FROM do_storage WHERE name = ? AND key = ?")
          .get(this.id, String(key));
        return row ? JSON.parse(row.value) : undefined;
      },

      put: async (keyOrEntries, value) => {
        if (typeof keyOrEntries === "string") {
          this.db
            .prepare(
              `INSERT INTO do_storage (name, key, value) VALUES (?, ?, ?)
               ON CONFLICT(name, key) DO UPDATE SET value = excluded.value`,
            )
            .run(this.id, keyOrEntries, JSON.stringify(value ?? null));
          return;
        }
        const upsert = this.db.prepare(
          `INSERT INTO do_storage (name, key, value) VALUES (?, ?, ?)
           ON CONFLICT(name, key) DO UPDATE SET value = excluded.value`,
        );
        for (const [key, entryValue] of Object.entries(keyOrEntries)) {
          upsert.run(this.id, key, JSON.stringify(entryValue ?? null));
        }
      },

      delete: async (key) => {
        this.db
          .prepare("DELETE FROM do_storage WHERE name = ? AND key = ?")
          .run(this.id, String(key));
      },

      deleteAll: async () => {
        this.db.prepare("DELETE FROM do_storage WHERE name = ?").run(this.id);
      },

      setAlarm: async (time) => {
        this.db
          .prepare(
            `INSERT INTO do_alarms (name, due) VALUES (?, ?)
             ON CONFLICT(name) DO UPDATE SET due = excluded.due`,
          )
          .run(this.id, Number(time));
        this.__instance.scheduleAlarm(Number(time));
      },
    };
  }

  acceptWebSocket(socket) {
    // acceptWebSocket receives the server half; the runtime routes events to
    // the client half (pair[0]), which the worker code returned in its 101.
    const half = socket && socket.__pair ? socket.__pair[0] : socket;
    half.__doState = this;
    half.__doInstance = this.__instance;
    this.__instance.sockets.push(half);
  }

  getWebSockets() {
    return this.__instance.sockets.filter((socket) => socket.__real !== null);
  }

  blockConcurrencyWhile(fn) {
    return fn();
  }
}


