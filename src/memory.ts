import fs from "node:fs";
import path from "node:path";
import { Firestore } from "@google-cloud/firestore";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface ConversationStore {
  getHistory(sessionId: string, limit: number): Promise<ChatMessage[]>;
  appendMessages(sessionId: string, messages: ChatMessage[]): Promise<void>;
  clearHistory(sessionId: string): Promise<void>;
  getBackendName(): string;
}

export class InMemoryStore implements ConversationStore {
  private readonly store = new Map<string, ChatMessage[]>();

  async getHistory(sessionId: string, limit: number): Promise<ChatMessage[]> {
    const items = this.store.get(sessionId) ?? [];
    return items.slice(-limit);
  }

  async appendMessages(sessionId: string, messages: ChatMessage[]): Promise<void> {
    const existing = this.store.get(sessionId) ?? [];
    const next = [...existing, ...messages].slice(-100);
    this.store.set(sessionId, next);
  }

  async clearHistory(sessionId: string): Promise<void> {
    this.store.delete(sessionId);
  }

  getBackendName(): string {
    return "memory";
  }
}

interface SqliteStatementLike {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
}

export class SqliteStore implements ConversationStore {
  private readonly db: SqliteDatabaseLike;

  private constructor(db: SqliteDatabaseLike) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conv_session ON conversation_messages(session_id, id);
    `);
  }

  static async create(sqlitePath: string): Promise<SqliteStore> {
    const resolved = path.isAbsolute(sqlitePath)
      ? sqlitePath
      : path.resolve(process.cwd(), sqlitePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const mod = (await import("node:sqlite" as string)) as {
      DatabaseSync: new (filename: string) => SqliteDatabaseLike;
    };
    const db = new mod.DatabaseSync(resolved);
    return new SqliteStore(db);
  }

  async getHistory(sessionId: string, limit: number): Promise<ChatMessage[]> {
    const stmt = this.db.prepare(`
      SELECT role, content, timestamp
      FROM conversation_messages
      WHERE session_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);
    const rows = stmt.all(sessionId, limit).reverse();
    return rows.map((row) => ({
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content ?? ""),
      timestamp: String(row.timestamp ?? new Date().toISOString()),
    }));
  }

  async appendMessages(sessionId: string, messages: ChatMessage[]): Promise<void> {
    const stmt = this.db.prepare(`
      INSERT INTO conversation_messages (session_id, role, content, timestamp)
      VALUES (?, ?, ?, ?)
    `);
    for (const msg of messages) {
      stmt.run(sessionId, msg.role, msg.content, msg.timestamp);
    }
  }

  async clearHistory(sessionId: string): Promise<void> {
    const stmt = this.db.prepare(`DELETE FROM conversation_messages WHERE session_id = ?`);
    stmt.run(sessionId);
  }

  getBackendName(): string {
    return "sqlite";
  }
}

export class FirestoreStore implements ConversationStore {
  private readonly firestore: Firestore;
  private readonly collectionName: string;

  constructor(collectionName: string) {
    this.firestore = new Firestore();
    this.collectionName = collectionName;
  }

  private getSessionDoc(sessionId: string) {
    const safeId = sessionId.replace(/[^a-zA-Z0-9_+.-]/g, "_");
    return this.firestore.collection(this.collectionName).doc(safeId);
  }

  async getHistory(sessionId: string, limit: number): Promise<ChatMessage[]> {
    const snap = await this.getSessionDoc(sessionId)
      .collection("messages")
      .orderBy("timestamp", "desc")
      .limit(limit)
      .get();

    return snap.docs
      .map((doc) => {
        const data = doc.data();
        return {
          role: data.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: String(data.content ?? ""),
          timestamp: String(data.timestamp ?? new Date().toISOString()),
        };
      })
      .reverse();
  }

  async appendMessages(sessionId: string, messages: ChatMessage[]): Promise<void> {
    const batch = this.firestore.batch();
    const messagesCol = this.getSessionDoc(sessionId).collection("messages");
    for (const msg of messages) {
      const ref = messagesCol.doc();
      batch.set(ref, {
        role: msg.role,
        content: msg.content,
        timestamp: msg.timestamp,
      });
    }
    await batch.commit();
  }

  async clearHistory(sessionId: string): Promise<void> {
    const messagesCol = this.getSessionDoc(sessionId).collection("messages");
    const snap = await messagesCol.get();
    if (snap.empty) return;
    const batch = this.firestore.batch();
    for (const doc of snap.docs) {
      batch.delete(doc.ref);
    }
    await batch.commit();
  }

  getBackendName(): string {
    return "firestore";
  }
}

export async function createConversationStore(
  backend: "firestore" | "sqlite" | "memory",
  options: { sqlitePath: string; firestoreCollection: string },
): Promise<ConversationStore> {
  if (backend === "firestore") {
    return new FirestoreStore(options.firestoreCollection);
  }
  if (backend === "sqlite") {
    try {
      return await SqliteStore.create(options.sqlitePath);
    } catch (error) {
      console.warn(
        "[memory] SQLite no disponible en este entorno; usando memoria RAM temporal:",
        error instanceof Error ? error.message : String(error),
      );
      return new InMemoryStore();
    }
  }
  return new InMemoryStore();
}
