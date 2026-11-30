/** Append-only migrations. Never edit a shipped migration; add a new one. */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'foundation: users, sessions, audit, chat, memory, agents, approvals, integrations, automations',
    sql: `
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner','operator','viewer')),
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );
    CREATE TABLE sessions (
      id_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      user_agent TEXT
    );
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      user_id TEXT,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      outcome TEXT NOT NULL DEFAULT 'ok',
      details_json TEXT
    );
    CREATE INDEX idx_audit_at ON audit_log(at);

    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user','assistant','system','tool')),
      content TEXT NOT NULL,
      agent TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);

    -- Persistent business memory (facts, decisions, preferences). Never secrets.
    CREATE TABLE memory (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('fact','decision','preference','context')),
      content TEXT NOT NULL,
      source TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE agent_tasks (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      input_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
      progress REAL NOT NULL DEFAULT 0,
      progress_label TEXT,
      result_json TEXT,
      error TEXT,
      conversation_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );
    CREATE INDEX idx_tasks_status ON agent_tasks(status, created_at);
    CREATE TABLE agent_task_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      level TEXT NOT NULL CHECK (level IN ('info','warn','error','step')),
      message TEXT NOT NULL
    );

    -- Every external / irreversible action needs an approval bound to the exact payload.
    CREATE TABLE approvals (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      target TEXT,
      summary TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','consumed','expired')),
      decided_by TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE integration_status (
      key TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_success_at TEXT,
      last_error TEXT,
      details_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE preferences (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE automations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      cron TEXT NOT NULL,
      timezone TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      task_kind TEXT NOT NULL,
      task_args_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE automation_executions (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id),
      scheduled_for TEXT,
      trigger TEXT NOT NULL CHECK (trigger IN ('schedule','manual','retry')),
      status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','missed','skipped')),
      task_id TEXT,
      summary_json TEXT,
      error TEXT,
      started_at TEXT,
      finished_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idx_exec_automation ON automation_executions(automation_id, created_at);
    `,
  },
  {
    version: 2,
    name: 'lead generation: businesses, sources, website checks, runs, research history, coverage, CRM activity',
    sql: `
    CREATE TABLE lead_runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('daily','manual','import')),
      run_date TEXT NOT NULL,
      timezone TEXT NOT NULL,
      target INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running','succeeded','partial','failed','cancelled')),
      provider TEXT NOT NULL,
      request_json TEXT NOT NULL,
      researched INTEGER NOT NULL DEFAULT 0,
      qualified INTEGER NOT NULL DEFAULT 0,
      no_website INTEGER NOT NULL DEFAULT 0,
      social_only INTEGER NOT NULL DEFAULT 0,
      excluded_website INTEGER NOT NULL DEFAULT 0,
      uncertain INTEGER NOT NULL DEFAULT 0,
      duplicates INTEGER NOT NULL DEFAULT 0,
      rejected_invalid INTEGER NOT NULL DEFAULT 0,
      redesign INTEGER NOT NULL DEFAULT 0,
      batches INTEGER NOT NULL DEFAULT 0,
      task_id TEXT,
      report_md_path TEXT,
      report_json_path TEXT,
      csv_path TEXT,
      errors_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE businesses (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      industry TEXT NOT NULL,
      category TEXT,
      country TEXT NOT NULL,
      state TEXT,
      city TEXT,
      address TEXT,
      description TEXT,
      services_json TEXT NOT NULL DEFAULT '[]',
      phone TEXT,
      phone_digits TEXT,
      email TEXT,
      instagram_url TEXT,
      facebook_url TEXT,
      linkedin_url TEXT,
      contact_page_url TEXT,
      google_maps_url TEXT,
      directory_links_json TEXT NOT NULL DEFAULT '[]',
      social_activity TEXT,
      reputation TEXT,
      website_status TEXT NOT NULL CHECK (website_status IN ('NO_WEBSITE_FOUND','SOCIAL_MEDIA_ONLY','WEBSITE_EXISTS','UNCERTAIN')),
      website_url TEXT,
      website_notes TEXT,
      opportunity_json TEXT,
      verified_fields_json TEXT NOT NULL DEFAULT '{}',
      inferred_fields_json TEXT NOT NULL DEFAULT '[]',
      missing_json TEXT NOT NULL DEFAULT '[]',
      confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
      research_date TEXT NOT NULL,
      verification_date TEXT NOT NULL,
      run_id TEXT REFERENCES lead_runs(id),
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_business_name_city ON businesses(normalized_name, city);
    CREATE INDEX idx_business_phone ON businesses(phone_digits);

    -- CRM layer on top of a business
    CREATE TABLE leads (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
      list TEXT NOT NULL CHECK (list IN ('primary','redesign','excluded','uncertain')),
      stage TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      score_breakdown_json TEXT NOT NULL DEFAULT '{}',
      archived INTEGER NOT NULL DEFAULT 0,
      contacted_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_leads_list ON leads(list, archived, score);

    CREATE TABLE lead_sources (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      title TEXT,
      kind TEXT NOT NULL,
      supports TEXT,
      accessed_at TEXT NOT NULL,
      http_status INTEGER,
      check_note TEXT,
      checked_at TEXT
    );
    CREATE TABLE website_checks (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      method TEXT NOT NULL,
      query_or_url TEXT NOT NULL,
      result TEXT NOT NULL,
      evidence TEXT,
      by TEXT NOT NULL,
      at TEXT NOT NULL
    );

    -- Every candidate ever researched (qualified or not), so later runs never repeat work.
    CREATE TABLE research_history (
      id TEXT PRIMARY KEY,
      normalized_name TEXT NOT NULL,
      city TEXT,
      state TEXT,
      country TEXT NOT NULL,
      industry TEXT,
      outcome TEXT NOT NULL,
      reason TEXT,
      business_id TEXT,
      run_id TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX idx_history_name ON research_history(normalized_name, city);

    CREATE TABLE geo_coverage (
      id TEXT PRIMARY KEY,
      country TEXT NOT NULL,
      state TEXT NOT NULL,
      city TEXT NOT NULL,
      industry TEXT NOT NULL,
      times INTEGER NOT NULL DEFAULT 0,
      qualified_found INTEGER NOT NULL DEFAULT 0,
      last_researched_at TEXT,
      UNIQUE (country, state, city, industry)
    );

    CREATE TABLE crm_activities (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL
    );
    CREATE TABLE follow_ups (
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL,
      note TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open','done','cancelled')),
      created_at TEXT NOT NULL,
      done_at TEXT
    );
    `,
  },
];
