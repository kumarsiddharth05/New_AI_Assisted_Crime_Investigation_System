/**
 * Real SQLite Persistence Layer using Node.js 22 built-in `node:sqlite` (`DatabaseSync`).
 * Implements versioned schema migrations (001–005), WAL mode, foreign key enforcement,
 * case-isolated storage, and managed binary asset SHA-256 verification.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface MigrationRecord {
  version: number;
  name: string;
  applied_at: string;
  checksum: string;
}

const MIGRATIONS: Array<{ version: number; name: string; sql: string }> = [
  {
    version: 1,
    name: "001_initial_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cases (
        case_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        case_type TEXT NOT NULL DEFAULT 'general_investigation',
        description TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        incident_window_start TEXT,
        incident_window_end TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        investigator TEXT NOT NULL DEFAULT 'Lead Investigator',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS case_counters (
        case_id TEXT NOT NULL,
        counter_key TEXT NOT NULL,
        current_value INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (case_id, counter_key),
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );

      CREATE TABLE IF NOT EXISTS case_snapshots (
        case_id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
    `,
  },
  {
    version: 2,
    name: "002_audit_and_evidence_events",
    sql: `
      CREATE TABLE IF NOT EXISTS audit_events (
        event_id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_ref TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_case_created ON audit_events(case_id, created_at);
    `,
  },
  {
    version: 3,
    name: "003_spatial_and_media_assets",
    sql: `
      CREATE TABLE IF NOT EXISTS managed_assets (
        asset_key TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        category TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        immutable INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_assets_case ON managed_assets(case_id, category);
    `,
  },
  {
    version: 4,
    name: "004_report_generation",
    sql: `
      CREATE TABLE IF NOT EXISTS report_revisions (
        report_revision_id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        report_id TEXT NOT NULL,
        revision_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        source_fingerprint_sha256 TEXT NOT NULL,
        pdf_sha256 TEXT NOT NULL,
        pdf_size_bytes INTEGER NOT NULL,
        page_count INTEGER NOT NULL,
        relative_path TEXT NOT NULL,
        config_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_reports_case ON report_revisions(case_id, report_id, revision_number);
    `,
  },
  {
    version: 5,
    name: "005_unified_entities_and_agent_chat",
    sql: `
      CREATE TABLE IF NOT EXISTS case_entities (
        entity_id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        role TEXT NOT NULL DEFAULT 'involved_individual',
        attributes_json TEXT NOT NULL DEFAULT '[]',
        source_ref TEXT NOT NULL,
        source_excerpt TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_entities_case ON case_entities(case_id);

      CREATE TABLE IF NOT EXISTS agent_messages (
        message_id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        cited_refs_json TEXT NOT NULL DEFAULT '[]',
        tool_traces_json TEXT NOT NULL DEFAULT '[]',
        model TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_messages_case ON agent_messages(case_id, created_at);
    `,
  },
  {
    version: 6,
    name: "006_case_scoped_entities",
    sql: `
      CREATE TABLE IF NOT EXISTS case_entities_v2 (
        entity_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        canonical_name TEXT NOT NULL,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        role TEXT NOT NULL DEFAULT 'involved_individual',
        attributes_json TEXT NOT NULL DEFAULT '[]',
        source_ref TEXT NOT NULL,
        source_excerpt TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        PRIMARY KEY (case_id, entity_id),
        FOREIGN KEY (case_id) REFERENCES cases(case_id) ON DELETE RESTRICT
      );
      INSERT OR IGNORE INTO case_entities_v2
        (entity_id, case_id, canonical_name, aliases_json, role, attributes_json, source_ref, source_excerpt, created_at)
      SELECT entity_id, case_id, canonical_name, aliases_json, role, attributes_json, source_ref, source_excerpt, created_at
      FROM case_entities;
      DROP TABLE case_entities;
      ALTER TABLE case_entities_v2 RENAME TO case_entities;
      CREATE INDEX IF NOT EXISTS idx_entities_case ON case_entities(case_id);
    `,
  },
];

export class InvestigationDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly assetsDir: string | null;

  constructor(dbPath = ":memory:", assetsDir: string | null = null) {
    this.dbPath = dbPath;
    this.assetsDir = assetsDir;

    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    if (assetsDir) {
      fs.mkdirSync(assetsDir, { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
    }
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.runMigrations();
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const applied = new Map<number, string>();
    const rows = this.db.prepare("SELECT version, checksum FROM schema_migrations").all() as Array<{
      version: number;
      checksum: string;
    }>;
    for (const r of rows) {
      applied.set(r.version, r.checksum);
    }

    for (const m of MIGRATIONS) {
      const checksum = createHash("sha256").update(m.sql.trim()).digest("hex");
      if (applied.has(m.version)) {
        continue;
      }
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        this.db.exec(m.sql);
        this.db
          .prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)")
          .run(m.version, m.name, checksum, new Date().toISOString());
        this.db.exec("COMMIT;");
      } catch (err) {
        this.db.exec("ROLLBACK;");
        throw err;
      }
    }
  }

  listMigrations(): MigrationRecord[] {
    return this.db
      .prepare("SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC")
      .all() as unknown as MigrationRecord[];
  }

  saveCaseSnapshot(
    meta: {
      case_id: string;
      title: string;
      subtitle: string;
      case_type: string;
      description: string;
      location: string;
      incident_window_start: string | null;
      incident_window_end: string | null;
      status: string;
      investigator: string;
      created_at: string;
    },
    payloadJson: string
  ): void {
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db
        .prepare(
          `INSERT INTO cases (
            case_id, title, subtitle, case_type, description, location,
            incident_window_start, incident_window_end, status, investigator, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(case_id) DO UPDATE SET
            title = excluded.title,
            subtitle = excluded.subtitle,
            case_type = excluded.case_type,
            description = excluded.description,
            location = excluded.location,
            incident_window_start = excluded.incident_window_start,
            incident_window_end = excluded.incident_window_end,
            status = excluded.status,
            investigator = excluded.investigator,
            updated_at = excluded.updated_at`
        )
        .run(
          meta.case_id,
          meta.title,
          meta.subtitle,
          meta.case_type,
          meta.description,
          meta.location,
          meta.incident_window_start,
          meta.incident_window_end,
          meta.status,
          meta.investigator,
          meta.created_at,
          now
        );

      this.db
        .prepare(
          `INSERT INTO case_snapshots (case_id, payload_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(case_id) DO UPDATE SET
             payload_json = excluded.payload_json,
             updated_at = excluded.updated_at`
        )
        .run(meta.case_id, payloadJson, now);
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  loadAllSnapshots(): Array<{ case_id: string; payload_json: string }> {
    return this.db
      .prepare("SELECT case_id, payload_json FROM case_snapshots ORDER BY case_id ASC")
      .all() as unknown as Array<{ case_id: string; payload_json: string }>;
  }

  appendAuditEvent(params: {
    case_id: string;
    entity_type: string;
    entity_ref: string;
    action: string;
    actor: string;
    details: Record<string, unknown>;
  }): void {
    const eventId = `EVT_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.db
      .prepare(
        `INSERT INTO audit_events (event_id, case_id, entity_type, entity_ref, action, actor, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        eventId,
        params.case_id,
        params.entity_type,
        params.entity_ref,
        params.action,
        params.actor,
        JSON.stringify(params.details),
        new Date().toISOString()
      );
  }

  listAuditEvents(caseId: string, limit = 80): Array<{
    event_id: string;
    entity_type: string;
    entity_ref: string;
    action: string;
    actor: string;
    details: Record<string, unknown>;
    created_at: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT event_id, entity_type, entity_ref, action, actor, details_json, created_at
         FROM audit_events WHERE case_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(caseId, limit) as Array<{
      event_id: string;
      entity_type: string;
      entity_ref: string;
      action: string;
      actor: string;
      details_json: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      event_id: r.event_id,
      entity_type: r.entity_type,
      entity_ref: r.entity_ref,
      action: r.action,
      actor: r.actor,
      details: JSON.parse(r.details_json),
      created_at: r.created_at,
    }));
  }

  private safeAssetPath(relativePath: string): string {
    if (!this.assetsDir) {
      throw new Error("Asset directory is not configured.");
    }
    if (relativePath.includes("\0") || relativePath.includes("..") || path.isAbsolute(relativePath)) {
      throw new Error(`Unsafe asset path rejected: ${relativePath}`);
    }
    const resolved = path.resolve(this.assetsDir, relativePath);
    const rootResolved = path.resolve(this.assetsDir);
    if (!resolved.startsWith(rootResolved + path.sep)) {
      throw new Error(`Path traversal rejected: ${relativePath}`);
    }
    return resolved;
  }

  persistBinaryAsset(params: {
    asset_key: string;
    case_id: string;
    category: "photo_original" | "spatial_rectified" | "report_pdf";
    relative_path: string;
    bytes: Buffer;
    mime_type: string;
    immutable?: boolean;
  }): { sha256: string; byte_size: number } {
    const sha256 = createHash("sha256").update(params.bytes).digest("hex");
    if (this.assetsDir) {
      const absPath = this.safeAssetPath(params.relative_path);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      if (params.immutable !== false && fs.existsSync(absPath)) {
        const existingHash = createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
        if (existingHash !== sha256) {
          throw new Error(`Immutable asset overwrite blocked for '${params.relative_path}'.`);
        }
      } else {
        const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpPath, params.bytes);
        fs.renameSync(tmpPath, absPath);
      }
    }

    this.db
      .prepare(
        `INSERT INTO managed_assets (asset_key, case_id, category, relative_path, sha256, byte_size, mime_type, immutable, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_key) DO UPDATE SET
           sha256 = excluded.sha256,
           byte_size = excluded.byte_size`
      )
      .run(
        params.asset_key,
        params.case_id,
        params.category,
        params.relative_path,
        sha256,
        params.bytes.length,
        params.mime_type,
        params.immutable === false ? 0 : 1,
        new Date().toISOString()
      );
    return { sha256, byte_size: params.bytes.length };
  }

  readBinaryAsset(relativePath: string): Buffer | null {
    if (!this.assetsDir) return null;
    const absPath = this.safeAssetPath(relativePath);
    if (!fs.existsSync(absPath)) return null;
    return fs.readFileSync(absPath);
  }

  deleteManagedAsset(caseId: string, assetKey: string): void {
    const row = this.db
      .prepare("SELECT relative_path FROM managed_assets WHERE case_id = ? AND asset_key = ?")
      .get(caseId, assetKey) as { relative_path: string } | undefined;
    this.db.prepare("DELETE FROM managed_assets WHERE case_id = ? AND asset_key = ?").run(caseId, assetKey);
    if (row && this.assetsDir) {
      try {
        const absPath = this.safeAssetPath(row.relative_path);
        if (fs.existsSync(absPath)) {
          fs.unlinkSync(absPath);
        }
      } catch {
        // Ignore missing/invalid path errors on cleanup
      }
    }
  }

  deleteCase(caseId: string): boolean {
    const existing = this.db.prepare("SELECT case_id FROM cases WHERE case_id = ?").get(caseId);
    if (!existing) return false;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db.prepare("DELETE FROM agent_messages WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM case_entities WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM report_revisions WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM managed_assets WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM audit_events WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM case_snapshots WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM case_counters WHERE case_id = ?").run(caseId);
      this.db.prepare("DELETE FROM cases WHERE case_id = ?").run(caseId);
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
    if (this.assetsDir) {
      const caseDir = path.resolve(this.assetsDir, "cases", caseId);
      const baseDir = path.resolve(this.assetsDir);
      if (caseDir.startsWith(baseDir + path.sep) && fs.existsSync(caseDir)) {
        fs.rmSync(caseDir, { recursive: true, force: true });
      }
    }
    return true;
  }

  persistReportRevisionRow(params: {
    report_revision_id: string;
    case_id: string;
    report_id: string;
    revision_number: number;
    title: string;
    source_fingerprint_sha256: string;
    pdf_sha256: string;
    pdf_size_bytes: number;
    page_count: number;
    relative_path: string;
    config_json: string;
    created_by: string;
    created_at: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO report_revisions (
          report_revision_id, case_id, report_id, revision_number, title,
          source_fingerprint_sha256, pdf_sha256, pdf_size_bytes, page_count,
          relative_path, config_json, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.report_revision_id,
        params.case_id,
        params.report_id,
        params.revision_number,
        params.title,
        params.source_fingerprint_sha256,
        params.pdf_sha256,
        params.pdf_size_bytes,
        params.page_count,
        params.relative_path,
        params.config_json,
        params.created_by,
        params.created_at
      );
  }

  verifyCaseAssetsIntegrity(caseId: string): {
    ok: boolean;
    checked: number;
    issues: Array<{ asset_key: string; category: string; issue: string }>;
  } {
    const rows = this.db
      .prepare("SELECT asset_key, category, relative_path, sha256 FROM managed_assets WHERE case_id = ?")
      .all(caseId) as Array<{ asset_key: string; category: string; relative_path: string; sha256: string }>;

    const issues: Array<{ asset_key: string; category: string; issue: string }> = [];
    if (this.assetsDir) {
      for (const r of rows) {
        try {
          const absPath = this.safeAssetPath(r.relative_path);
          if (!fs.existsSync(absPath)) {
            issues.push({ asset_key: r.asset_key, category: r.category, issue: "File missing on disk" });
            continue;
          }
          const liveHash = createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
          if (liveHash !== r.sha256) {
            issues.push({
              asset_key: r.asset_key,
              category: r.category,
              issue: `SHA-256 mismatch (expected ${r.sha256.slice(0, 12)}, got ${liveHash.slice(0, 12)})`,
            });
          }
        } catch (err) {
          issues.push({
            asset_key: r.asset_key,
            category: r.category,
            issue: err instanceof Error ? err.message : "Asset verification error",
          });
        }
      }
    }
    return { ok: issues.length === 0, checked: rows.length, issues };
  }

  replaceCaseEntities(
    caseId: string,
    entities: Array<{
      entity_id: string;
      canonical_name: string;
      aliases: string[];
      role: string;
      attributes: string[];
      source_ref: string;
      source_excerpt: string;
      created_at: string;
    }>
  ): void {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      this.db.prepare("DELETE FROM case_entities WHERE case_id = ?").run(caseId);
      const stmt = this.db.prepare(
        `INSERT INTO case_entities (
          entity_id, case_id, canonical_name, aliases_json, role, attributes_json, source_ref, source_excerpt, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const e of entities) {
        stmt.run(
          e.entity_id,
          caseId,
          e.canonical_name,
          JSON.stringify(e.aliases),
          e.role,
          JSON.stringify(e.attributes),
          e.source_ref,
          e.source_excerpt,
          e.created_at
        );
      }
      this.db.exec("COMMIT;");
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  saveAgentMessage(msg: {
    message_id: string;
    case_id: string;
    role: "user" | "assistant";
    content: string;
    cited_refs: string[];
    tool_traces: Array<{ tool: string; args: Record<string, unknown>; summary: string }>;
    model: string | null;
    created_at: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO agent_messages (
          message_id, case_id, role, content, cited_refs_json, tool_traces_json, model, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        msg.message_id,
        msg.case_id,
        msg.role,
        msg.content,
        JSON.stringify(msg.cited_refs),
        JSON.stringify(msg.tool_traces),
        msg.model,
        msg.created_at
      );
  }

  listAgentMessages(caseId: string, limit = 500): Array<{
    message_id: string;
    case_id: string;
    role: "user" | "assistant";
    content: string;
    cited_refs: string[];
    tool_traces: Array<{ tool: string; args: Record<string, unknown>; summary: string }>;
    model: string | null;
    created_at: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT message_id, case_id, role, content, cited_refs_json, tool_traces_json, model, created_at
         FROM agent_messages WHERE case_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?`
      )
      .all(caseId, limit) as Array<{
      message_id: string;
      case_id: string;
      role: string;
      content: string;
      cited_refs_json: string;
      tool_traces_json: string;
      model: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      message_id: r.message_id,
      case_id: r.case_id,
      role: r.role === "user" ? "user" : "assistant",
      content: r.content,
      cited_refs: JSON.parse(r.cited_refs_json || "[]"),
      tool_traces: JSON.parse(r.tool_traces_json || "[]"),
      model: r.model,
      created_at: r.created_at,
    }));
  }

  clearAgentMessages(caseId: string): void {
    this.db.prepare("DELETE FROM agent_messages WHERE case_id = ?").run(caseId);
  }

  close(): void {
    this.db.close();
  }
}
