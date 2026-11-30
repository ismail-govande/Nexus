import type { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import { admin, as, freshDatabase, migrationFiles, type Result } from './harness.js';

// Every migration is run unchanged on a throwaway Postgres, then exercised as each kind of user.
// Nothing here touches the live Supabase project.
const O = '00000000-0000-4000-8000-0000000000a1'; // owner
const S = '00000000-0000-4000-8000-0000000000a2'; // social media manager (invited via the real trigger path)
const S2 = '00000000-0000-4000-8000-0000000000a3'; // a second employee
const D = '00000000-0000-4000-8000-0000000000a4'; // deactivated employee
const X = '00000000-0000-4000-8000-0000000000a5'; // signed-up stranger, never invited

const owner = { role: 'authenticated' as const, uid: O };
const smm = { role: 'authenticated' as const, uid: S };
const smm2 = { role: 'authenticated' as const, uid: S2 };
const deactivated = { role: 'authenticated' as const, uid: D };
const stranger = { role: 'authenticated' as const, uid: X };
const anon = { role: 'anon' as const };
const service = { role: 'service_role' as const };

const hidden = (r: Result) => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  expect(r.ok && r.rows.length).toBe(0);
};
const refused = (r: Result, pattern?: RegExp) => {
  expect(r.ok, 'expected the database to refuse this').toBe(false);
  if (pattern && !r.ok) expect(r.error).toMatch(pattern);
};
const accepted = (r: Result) => expect(r.ok, JSON.stringify(r)).toBe(true);
const rows = (r: Result) => (r.ok ? r.rows : []);

let db: PGlite;
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase();
  // Auth users
  for (const [id, email] of [[O, 'owner@example.test'], [S, 'smm@example.test'], [S2, 'smm2@example.test'], [D, 'gone@example.test'], [X, 'stranger@example.test']]) {
    await admin(db, 'insert into auth.users (id, email) values ($1, $2)', [id, email]);
  }
  // The owner is created once, deliberately (the bootstrap script). Everyone else comes through invitations.
  await admin(db, "insert into public.profiles (id, email, display_name, role, status) values ($1, 'owner@example.test', 'Owner', 'owner', 'active')", [O]);
  // S: the real path. Owner invites, Auth creates the user, the trigger builds the profile, confirming activates it.
  await admin(db, "delete from auth.users where id = $1", [S]);
  await admin(db, "insert into public.invitations (email, invited_by) values ('smm@example.test', $1)", [O]);
  await admin(db, "insert into auth.users (id, email) values ($1, 'smm@example.test')", [S]);
  await admin(db, 'update auth.users set email_confirmed_at = now() where id = $1', [S]);
  // S2 and D: same path
  for (const [id, email] of [[S2, 'smm2@example.test'], [D, 'gone@example.test']]) {
    await admin(db, 'delete from auth.users where id = $1', [id]);
    await admin(db, 'insert into public.invitations (email, invited_by) values ($1, $2)', [email, O]);
    await admin(db, 'insert into auth.users (id, email) values ($1, $2)', [id, email]);
    await admin(db, 'update auth.users set email_confirmed_at = now() where id = $1', [id]);
  }
  await admin(db, "update public.profiles set status = 'deactivated', deactivated_at = now() where id = $1", [D]);
}, 120_000);

describe('migrations', () => {
  it('has the seven migration files, in a strict order', () => {
    const files = migrationFiles();
    expect(files).toHaveLength(7);
    expect([...files].sort()).toEqual(files);
    expect(files.map((f) => f.split('_').slice(1).join('_'))).toEqual([
      'identity_and_access.sql', 'leads_and_research.sql', 'agents_tasks_approvals.sql', 'crm_clients_projects.sql',
      'social_content_workflow.sql', 'storage_reels.sql', 'seed_agents.sql',
    ]);
  });
});

describe('structure: deny by default', () => {
  it('has Row Level Security on every table in public', async () => {
    const off = await admin(db, "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity");
    expect(off).toEqual([]);
  });
  it('gives anon no privilege on any table', async () => {
    const r = await admin(db, "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and has_table_privilege('anon', oid, 'select,insert,update,delete,truncate,references,trigger')");
    expect(r).toEqual([]);
  });
  it('never lets signed-in users truncate, reference or add triggers to any table', async () => {
    const r = await admin(db, "select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and has_table_privilege('authenticated', oid, 'truncate,references,trigger')");
    expect(r).toEqual([]);
  });
  it('every policy is TO authenticated (none applies to anon or public)', async () => {
    const r = await admin(db, "select policyname, roles::text from pg_policies where schemaname in ('public','storage') and roles::text <> '{authenticated}'");
    expect(r).toEqual([]);
  });
  it('only these policies exist for non-owners; every other policy is owner-only', async () => {
    const r = await admin(db, "select policyname from pg_policies where schemaname in ('public','storage') and policyname not like '%owner%' order by policyname");
    expect(r.map((x) => x.policyname)).toEqual([
      'assignments_smm_select', 'assignments_smm_update', 'content_assets_smm_select', 'content_items_smm_select', 'content_items_smm_update',
      'content_performance_smm_select', 'content_status_history_smm_select', 'profiles_select_self', 'profiles_update_self',
      'publishing_records_smm_insert', 'publishing_records_smm_select', 'reels_smm_read_assigned',
    ]);
  });
  it('has no functions in public (nothing callable as an API endpoint)', async () => {
    const r = await admin(db, "select proname from pg_proc where pronamespace = 'public'::regnamespace");
    expect(r).toEqual([]);
  });
  it('every SECURITY DEFINER function pins its search_path', async () => {
    const r = await admin(db, "select proname from pg_proc where pronamespace = 'private'::regnamespace and prosecdef and not coalesce(proconfig::text like '%search_path=%', false)");
    expect(r).toEqual([]);
  });
  it('private helper functions cannot be executed by anon', async () => {
    const r = await admin(db, "select p.proname from pg_proc p where p.pronamespace = 'private'::regnamespace and has_function_privilege('anon', p.oid, 'execute')");
    expect(r).toEqual([]);
  });
  it('indexes every foreign key column', async () => {
    const r = await admin(db, `
      select c.conrelid::regclass::text as tbl, c.conname from pg_constraint c
      where c.contype = 'f' and c.connamespace = 'public'::regnamespace
        and not exists (select 1 from pg_index i where i.indrelid = c.conrelid
          and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] = c.conkey)`);
    expect(r).toEqual([]);
  });
  it('keeps the storage bucket private', async () => {
    expect(await admin(db, "select public from storage.buckets where id = 'reels'")).toEqual([{ public: false }]);
  });
});

describe('identity, roles and invitations', () => {
  it('created the employee profile from the invitation, with the invited role, and activated it on confirmation', async () => {
    const p = await admin(db, 'select role, status, invited_by from public.profiles where id = $1', [S]);
    expect(p).toEqual([{ role: 'social_media_manager', status: 'active', invited_by: O }]);
    const inv = await admin(db, "select status from public.invitations where email = 'smm@example.test'");
    expect(inv).toEqual([{ status: 'accepted' }]);
  });
  it('gives an uninvited sign-up no profile and therefore no access', async () => {
    expect(await admin(db, 'select 1 from public.profiles where id = $1', [X])).toEqual([]);
    hidden(await as(db, stranger, 'select * from public.profiles'));
    hidden(await as(db, stranger, 'select * from public.businesses'));
    hidden(await as(db, stranger, 'select * from public.content_items'));
  });
  it('ignores a role claimed in user metadata', async () => {
    await admin(db, 'insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)', ['00000000-0000-4000-8000-0000000000b1', 'sneaky@example.test', '{"role":"owner"}']);
    expect(await admin(db, "select 1 from public.profiles where email = 'sneaky@example.test'")).toEqual([]);
  });
  it('only ever invites the employee role, and allows one open invitation per email', async () => {
    refused(await as(db, owner, "insert into public.invitations (email, role, invited_by) values ('a@example.test', 'owner', $1)", [O]), /check|violates/);
    accepted(await as(db, owner, "insert into public.invitations (email, invited_by) values ('open@example.test', $1)", [O]));
    refused(await as(db, owner, "insert into public.invitations (email, invited_by) values ('open@example.test', $1)", [O]), /duplicate|unique/);
  });
  it('allows only one owner, ever', async () => {
    refused(await as(db, service, "insert into public.profiles (id, email, role, status) values ($1, 'x@example.test', 'owner', 'active')", [X]), /unique|duplicate|violates/);
  });
  it('lets the employee read only her own profile, and only change her display name', async () => {
    const r = await as(db, smm, 'select id from public.profiles');
    expect(rows(r)).toEqual([{ id: S }]);
    accepted(await as(db, smm, "update public.profiles set display_name = 'Sam' where id = $1", [S]));
    refused(await as(db, smm, "update public.profiles set role = 'owner' where id = $1", [S]), /permission denied/);
    refused(await as(db, smm, "update public.profiles set status = 'active', email = 'x@y.z' where id = $1", [S]), /permission denied/);
    // and cannot touch anyone else's row
    const other = await as(db, smm, "update public.profiles set display_name = 'hacked' where id = $1 returning id", [O]);
    hidden(other);
  });
  it('lets the owner read every profile and every invitation, the employee none of the invitations', async () => {
    expect(rows(await as(db, owner, 'select id from public.profiles')).length).toBe(4);
    expect(rows(await as(db, owner, 'select id from public.invitations')).length).toBeGreaterThan(0);
    hidden(await as(db, smm, 'select * from public.invitations'));
    refused(await as(db, smm, "insert into public.invitations (email, invited_by) values ('z@example.test', $1)", [S]));
  });
  it('cuts off a deactivated employee at once, even with a valid session', async () => {
    hidden(await as(db, deactivated, 'select * from public.profiles'));
  });
  it('rejects anonymous visitors from everything', async () => {
    for (const t of ['profiles', 'businesses', 'content_items', 'agents', 'approvals', 'invitations', 'activity_log']) {
      refused(await as(db, anon, `select * from public.${t}`), /permission denied/);
    }
  });
});

describe('owner-only business data is invisible to the Social Media Manager', () => {
  beforeAll(async () => {
    const [biz] = await admin(db, `insert into public.businesses (name, normalized_name, normalized_city, industry, country, website_status, confidence, research_date, verification_date, provider)
      values ('Test Cafe', 'test cafe', 'austin', 'Cafes', 'United States', 'NO_WEBSITE_FOUND', 'high', current_date, current_date, 'test') returning id`);
    ids.biz = biz.id as string;
    await admin(db, "insert into public.leads (business_id, list, stage, score) values ($1, 'primary', 'Qualified', 80)", [ids.biz]);
    await admin(db, "insert into public.clients (name, status) values ('Client One', 'active')");
    await admin(db, "insert into public.proposals (business_id, title, total_amount) values ($1, 'Secret pricing', 4200)", [ids.biz]);
    await admin(db, "insert into public.crm_activities (business_id, kind, content, actor_type, actor_label) values ($1, 'note', 'private note', 'user', 'owner')", [ids.biz]);
    await admin(db, "insert into public.app_settings (key, value) values ('leads.target', '20')");
    await admin(db, "insert into public.memory (kind, content, source) values ('fact', 'Prefers architecture firms', 'test')");
    await admin(db, "insert into public.activity_log (actor_type, actor_label, action) values ('system', 'test', 'seed')");
  });
  const tables = ['businesses', 'leads', 'lead_runs', 'lead_sources', 'website_checks', 'research_history', 'geo_coverage', 'clients', 'crm_activities', 'follow_ups', 'website_audits', 'proposals', 'projects', 'project_updates', 'agents', 'agent_tasks', 'agent_task_logs', 'agent_task_dependencies', 'approvals', 'conversations', 'messages', 'memory', 'automations', 'automation_executions', 'app_settings', 'integration_status', 'activity_log', 'invitations', 'content_reviews'];
  it('lets the owner read the data', async () => {
    expect(rows(await as(db, owner, 'select id from public.businesses')).length).toBe(1);
    expect(rows(await as(db, owner, 'select id from public.proposals')).length).toBe(1);
    expect(rows(await as(db, owner, 'select id from public.agents')).length).toBe(20);
  });
  it.each(tables)('hides %s from the Social Media Manager', async (t) => {
    hidden(await as(db, smm, `select * from public.${t}`));
  });
  it.each(tables)('hides %s from an uninvited signed-in user', async (t) => {
    hidden(await as(db, stranger, `select * from public.${t}`));
  });
  it('stops the employee changing or deleting business data even by guessing ids', async () => {
    hidden(await as(db, smm, "update public.businesses set name = 'pwned' returning id"));
    hidden(await as(db, smm, 'delete from public.proposals returning id'));
    refused(await as(db, smm, "insert into public.clients (name) values ('x')"), /row-level security/);
    refused(await as(db, smm, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('lead-hunter', 'k', 't', 'user')"), /row-level security/);
    expect((await admin(db, 'select name from public.businesses'))[0].name).toBe('Test Cafe');
  });
  it('keeps the activity log append-only for everyone, including the backend', async () => {
    refused(await as(db, owner, "update public.activity_log set action = 'x'"), /permission denied/);
    refused(await as(db, owner, 'delete from public.activity_log'), /permission denied/);
    refused(await as(db, service, "update public.activity_log set action = 'x'"), /append-only/);
    refused(await as(db, service, 'delete from public.activity_log'), /append-only/);
    refused(await as(db, owner, "insert into public.activity_log (actor_type, actor_label, action) values ('user','o','fake')"), /permission denied/);
  });
});

describe('approvals: the orchestrator can ask but never decide', () => {
  const hash = 'a'.repeat(64);
  it('lets the backend create a pending request and nothing else', async () => {
    accepted(await as(db, service, `insert into public.approvals (action, summary, payload, payload_hash, requested_by_type, requested_by_agent) values ('email.send', 'Email to Test Cafe', '{"to":"x"}', $1, 'agent', 'cold-email-agent')`, [hash]));
    refused(await as(db, service, `insert into public.approvals (action, summary, payload, payload_hash, requested_by_type, status) values ('email.send', 's', '{}', $1, 'agent', 'approved')`, [hash]), /created pending/);
    const [a] = await admin(db, "select id from public.approvals where action = 'email.send' limit 1");
    ids.approval = a.id as string;
  });
  it('refuses a decision from the backend or any agent, even naming the owner', async () => {
    refused(await as(db, service, "update public.approvals set status = 'approved', decided_by = $1, decided_at = now() where id = $2", [O, ids.approval]), /only the signed-in owner/);
    expect((await admin(db, 'select status from public.approvals where id = $1', [ids.approval]))[0].status).toBe('pending');
  });
  it('refuses a decision from the employee, and she cannot even see approvals', async () => {
    hidden(await as(db, smm, 'select * from public.approvals'));
    hidden(await as(db, smm, "update public.approvals set status = 'approved', decided_by = $1 where id = $2 returning id", [S, ids.approval]));
  });
  it('refuses the owner deciding as somebody else', async () => {
    refused(await as(db, owner, "update public.approvals set status = 'approved', decided_by = $1 where id = $2", [S, ids.approval]));
  });
  it('lets the signed-in owner approve, but never change what was approved', async () => {
    refused(await as(db, owner, "update public.approvals set payload = '{\"to\":\"evil\"}' where id = $1", [ids.approval]), /permission denied/);
    refused(await as(db, service, "update public.approvals set payload = '{\"to\":\"evil\"}' where id = $1", [ids.approval]), /immutable/);
    accepted(await as(db, owner, "update public.approvals set status = 'approved', decided_by = $1, decided_at = now() where id = $2", [O, ids.approval]));
  });
  it('is single use, and only when the hash matches', async () => {
    hidden(await as(db, service, "update public.approvals set status = 'consumed' where id = $1 and status = 'approved' and payload_hash = $2 returning id", [ids.approval, 'b'.repeat(64)]));
    expect(rows(await as(db, service, "update public.approvals set status = 'consumed' where id = $1 and status = 'approved' and payload_hash = $2 returning id", [ids.approval, hash])).length).toBe(1);
    hidden(await as(db, service, "update public.approvals set status = 'consumed' where id = $1 and status = 'approved' and payload_hash = $2 returning id", [ids.approval, hash]));
    refused(await as(db, service, "update public.approvals set status = 'approved' where id = $1", [ids.approval]), /invalid approval transition/);
  });
  it('lets nobody delete approval history through the API', async () => {
    refused(await as(db, owner, 'delete from public.approvals'), /permission denied/);
  });
  it('cannot send a proposal without an approval and an owner-set price', async () => {
    refused(await as(db, owner, "update public.proposals set status = 'sent'"), /proposals_sent_needs_approval/);
  });
});

describe('social content workflow', () => {
  const item = async (title: string) => (await admin(db, 'insert into public.content_items (title) values ($1) returning id', [title]))[0].id as string;
  const step = (id: string, status: string, who: Parameters<typeof as>[1] = service) => as(db, who, 'update public.content_items set status = $1 where id = $2 returning id', [status, id]);

  beforeAll(async () => {
    ids.item = await item('Website mistakes Reel');
    ids.other = await item('Unrelated draft');
  });

  it('lets agents move content only as far as "awaiting owner approval"', async () => {
    accepted(await step(ids.item, 'in_production'));
    accepted(await step(ids.item, 'awaiting_qc'));
    accepted(await step(ids.item, 'awaiting_owner_approval'));
    refused(await step(ids.item, 'approved'), /service cannot move content/);
    refused(await step(ids.item, 'assigned'), /cannot move content/);
    refused(await step(ids.item, 'published'), /cannot move content/);
  });
  it('refuses to create content that is already approved or published', async () => {
    refused(await as(db, service, "insert into public.content_items (title, status) values ('sneaky', 'approved')"), /created as an idea/);
    refused(await as(db, owner, "insert into public.content_items (title, status) values ('sneaky', 'published')"), /created as an idea/);
  });
  it('requires a passed quality check before the owner can approve', async () => {
    refused(await step(ids.item, 'approved', owner), /content_approved_needs_qc_and_owner/);
    accepted(await as(db, owner, "update public.content_items set qc_status = 'passed' where id = $1", [ids.item]));
  });
  it('does not let the employee see content that is not assigned to her', async () => {
    hidden(await as(db, smm, 'select * from public.content_items'));
  });
  it('lets only the signed-in owner approve, stamping the owner as approver', async () => {
    hidden(await as(db, smm, "update public.content_items set status = 'approved' where id = $1 returning id", [ids.item])); // she cannot even see it yet
    const r = await as(db, owner, "update public.content_items set status = 'approved' where id = $1 returning approved_by, approved_at", [ids.item]);
    accepted(r);
    expect(rows(r)[0].approved_by).toBe(O);
    expect(rows(r)[0].approved_at).toBeTruthy();
    refused(await as(db, owner, "update public.content_items set approved_by = $1 where id = $2", [S, ids.item]), /cannot be edited directly/);
  });
  it('assigns only approved content, only to an active Social Media Manager, only by the owner', async () => {
    refused(await as(db, owner, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.other, S, O]), /only approved content/);
    refused(await as(db, owner, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, O, O]), /active Social Media Manager/);
    refused(await as(db, owner, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, D, O]), /active Social Media Manager/);
    refused(await as(db, smm, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, S, S]), /(row-level security|only the signed-in owner)/);
    refused(await as(db, service, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, S, O]), /only the signed-in owner/);
    accepted(await as(db, owner, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, S, O]));
    expect((await admin(db, 'select status from public.content_items where id = $1', [ids.item]))[0].status).toBe('assigned');
    refused(await as(db, owner, "insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)", [ids.item, S2, O]), /(only approved|unique|duplicate)/);
  });
  it('shows the assigned item to her only, and not to a different employee', async () => {
    expect(rows(await as(db, smm, 'select id from public.content_items')).map((x) => x.id)).toEqual([ids.item]);
    hidden(await as(db, smm2, 'select * from public.content_items'));
    hidden(await as(db, smm2, 'select * from public.assignments'));
    expect(rows(await as(db, smm, 'select id from public.assignments')).length).toBe(1);
  });
  it('hides owner-only review notes and QC reports from her', async () => {
    await admin(db, "insert into public.content_reviews (content_item_id, owner_notes) values ($1, 'private')", [ids.item]);
    hidden(await as(db, smm, 'select * from public.content_reviews'));
  });
  it('lets her change only publishing status and the post URL, not the content', async () => {
    refused(await as(db, smm, "update public.content_items set caption = 'my own caption' where id = $1", [ids.item]), /only update publishing status/);
    refused(await as(db, smm, "update public.content_items set script = 'rewritten' where id = $1", [ids.item]), /only update publishing status/);
    refused(await as(db, smm, "update public.content_items set approved_by = $1 where id = $2", [S, ids.item]), /only update publishing status/);
    refused(await as(db, smm, "update public.content_items set status = 'approved' where id = $1", [ids.item]), /(cannot move|row-level)/);
    refused(await as(db, smm, "update public.content_items set status = 'archived' where id = $1", [ids.item]), /cannot move/);
    hidden(await as(db, smm2, "update public.content_items set status = 'ready_to_publish' where id = $1 returning id", [ids.item]));
    hidden(await as(db, smm, "update public.content_items set status = 'ready_to_publish' where id = $1 returning id", [ids.other]));
  });
  it('lets her mark it ready, then published only with a real Instagram URL', async () => {
    accepted(await step(ids.item, 'ready_to_publish', smm));
    refused(await as(db, smm, "update public.content_items set status = 'published' where id = $1", [ids.item]), /content_published_needs_url/);
    refused(await as(db, smm, "update public.content_items set status = 'published', instagram_post_url = 'https://evil.example/x' where id = $1", [ids.item]), /instagram_post_url_check|violates/);
    accepted(await as(db, smm, "update public.content_items set status = 'published', instagram_post_url = 'https://www.instagram.com/reel/abc123/' where id = $1", [ids.item]));
    expect((await admin(db, 'select published_at from public.content_items where id = $1', [ids.item]))[0].published_at).toBeTruthy();
  });
  it('lets her record publishing for her item only, as herself, and never edit it afterwards', async () => {
    accepted(await as(db, smm, "insert into public.publishing_records (content_item_id, published_by, instagram_post_url, notes) values ($1, $2, 'https://www.instagram.com/reel/abc123/', 'posted 6pm')", [ids.item, S]));
    refused(await as(db, smm, "insert into public.publishing_records (content_item_id, published_by, instagram_post_url) values ($1, $2, 'https://www.instagram.com/reel/zzz/')", [ids.other, S]), /(row-level security|not allowed)/);
    refused(await as(db, smm, "insert into public.publishing_records (content_item_id, published_by, instagram_post_url) values ($1, $2, 'https://www.instagram.com/reel/zzz/')", [ids.item, O]), /(row-level security|published_by must be you)/);
    refused(await as(db, service, "insert into public.publishing_records (content_item_id, published_by, instagram_post_url) values ($1, $2, 'https://www.instagram.com/reel/zzz/')", [ids.item, S]), /never automatically/);
    hidden(await as(db, smm, "update public.publishing_records set notes = 'edited' returning id"));
    hidden(await as(db, smm, 'delete from public.publishing_records returning id'));
    expect(rows(await as(db, smm, 'select id from public.publishing_records')).length).toBe(1);
    hidden(await as(db, smm2, 'select * from public.publishing_records'));
  });
  it('lets her update only her own assignment progress and notes', async () => {
    accepted(await as(db, smm, "update public.assignments set status = 'accepted', notes = 'on it' where assignee_id = $1", [S]));
    refused(await as(db, smm, "update public.assignments set assignee_id = $1 where assignee_id = $2", [S2, S]), /only update status and notes/);
    refused(await as(db, smm, "update public.assignments set content_item_id = $1 where assignee_id = $2", [ids.other, S]), /only update status and notes/);
    accepted(await as(db, smm, "update public.assignments set status = 'completed' where assignee_id = $1", [S]));
    expect((await admin(db, 'select completed_at from public.assignments where assignee_id = $1', [S]))[0].completed_at).toBeTruthy();
  });
  it('records every status change, and shows her the history of her own item only', async () => {
    const hist = rows(await as(db, owner, 'select to_status from public.content_status_history where content_item_id = $1 order by id', [ids.item]));
    expect(hist.map((h) => h.to_status)).toEqual(['idea', 'in_production', 'awaiting_qc', 'awaiting_owner_approval', 'approved', 'assigned', 'ready_to_publish', 'published']);
    expect(rows(await as(db, smm, 'select id from public.content_status_history where content_item_id = $1', [ids.item])).length).toBe(8);
    hidden(await as(db, smm, 'select * from public.content_status_history where content_item_id = $1', [ids.other]));
    refused(await as(db, owner, "insert into public.content_status_history (content_item_id, to_status, actor_type) values ($1, 'x', 'user')", [ids.item]), /permission denied/);
  });
  it('cannot be tampered with by creating or deleting content as the employee', async () => {
    refused(await as(db, smm, "insert into public.content_items (title) values ('mine')"), /row-level security/);
    hidden(await as(db, smm, 'delete from public.content_items returning id'));
  });
  it('lets her see performance only for her own items', async () => {
    await admin(db, "insert into public.content_performance (content_item_id, metrics) values ($1, '{\"views\": 10}'), ($2, '{\"views\": 99}')", [ids.item, ids.other]);
    expect(rows(await as(db, smm, 'select metrics from public.content_performance')).length).toBe(1);
    refused(await as(db, smm, "insert into public.content_performance (content_item_id, metrics) values ($1, '{}')", [ids.item]), /row-level security/);
  });
  it('removes her access when the owner cancels the assignment or deactivates her', async () => {
    expect(rows(await as(db, smm, 'select id from public.content_items')).length).toBe(1);
    await admin(db, "update public.profiles set status = 'deactivated', deactivated_at = now() where id = $1", [S]);
    hidden(await as(db, smm, 'select * from public.content_items'));
    hidden(await as(db, smm, 'select * from public.assignments'));
    hidden(await as(db, smm, 'select * from public.profiles'));
    await admin(db, "update public.profiles set status = 'active', deactivated_at = null where id = $1", [S]);
    expect(rows(await as(db, smm, 'select id from public.content_items')).length).toBe(1);
    // the backend may cancel an assignment (e.g. on deactivation) but nothing else about it
    refused(await as(db, service, "update public.assignments set status = 'completed' where assignee_id = $1", [S]), /can only cancel/);
    refused(await as(db, service, "update public.assignments set assignee_id = $1 where assignee_id = $2", [S2, S]), /can only cancel/);
    accepted(await as(db, service, "update public.assignments set status = 'cancelled' where assignee_id = $1", [S]));
    hidden(await as(db, smm, 'select * from public.content_items'));
  });
});

describe('private Reel storage', () => {
  beforeAll(async () => {
    const [i] = await admin(db, "insert into public.content_items (title) values ('Storage test') returning id");
    ids.sitem = i.id as string;
    await admin(db, "update public.content_items set status = 'in_production' where id = $1", [ids.sitem]);
    await admin(db, "update public.content_items set status = 'awaiting_qc' where id = $1", [ids.sitem]);
    await admin(db, "update public.content_items set status = 'awaiting_owner_approval', qc_status = 'passed' where id = $1", [ids.sitem]);
    await as(db, owner, "update public.content_items set status = 'approved' where id = $1", [ids.sitem]);
    await as(db, owner, 'insert into public.assignments (content_item_id, assignee_id, assigned_by) values ($1, $2, $3)', [ids.sitem, S, O]);
    const p = `content/${ids.sitem}/reel.mp4`;
    const q = `content/${ids.other}/other.mp4`;
    const failing = `content/${ids.sitem}/draft.mp4`;
    await admin(db, "insert into public.content_assets (content_item_id, kind, storage_path, qc_status) values ($1, 'video', $2, 'passed'), ($3, 'video', $4, 'passed'), ($1, 'video', $5, 'failed')", [ids.sitem, p, ids.other, q, failing]);
    for (const n of [p, q, failing]) await admin(db, "insert into storage.objects (bucket_id, name) values ('reels', $1)", [n]);
    ids.mine = p;
    ids.theirs = q;
    ids.failing = failing;
  });
  it('lets her read the passed Reel of her own assigned item', async () => {
    expect(rows(await as(db, smm, "select name from storage.objects where bucket_id = 'reels'")).map((r) => r.name)).toEqual([ids.mine]);
    expect(rows(await as(db, smm, 'select id from public.content_assets')).length).toBe(1);
  });
  it('does not show it to a different employee, a stranger, or an anonymous visitor', async () => {
    hidden(await as(db, smm2, "select name from storage.objects where bucket_id = 'reels'"));
    hidden(await as(db, stranger, "select name from storage.objects where bucket_id = 'reels'"));
    refused(await as(db, anon, "select name from storage.objects where bucket_id = 'reels'"), /permission denied/);
  });
  it('never lets her upload, replace or delete anything', async () => {
    refused(await as(db, smm, "insert into storage.objects (bucket_id, name) values ('reels', 'content/x/evil.mp4')"), /row-level security/);
    hidden(await as(db, smm, "update storage.objects set name = 'content/x/renamed.mp4' where bucket_id = 'reels' returning id"));
    hidden(await as(db, smm, "delete from storage.objects where bucket_id = 'reels' returning id"));
  });
  it('gives the owner full access to the bucket', async () => {
    expect(rows(await as(db, owner, "select name from storage.objects where bucket_id = 'reels'")).length).toBe(3);
    accepted(await as(db, owner, "insert into storage.objects (bucket_id, name) values ('reels', 'content/y/new.mp4')"));
  });
});

describe('agents: the registry supports future agents without schema changes', () => {
  it('seeds every agent the code knows about, with honest built flags', async () => {
    const r = await admin(db, "select count(*)::int as n, count(*) filter (where built)::int as built from public.agents");
    expect(r).toEqual([{ n: 20, built: 5 }]);
  });
  it('caps every agent below "external": risky actions always need an approval', async () => {
    expect(await admin(db, "select id from public.agents where max_risk not in ('read','write','research')")).toEqual([]);
    refused(await as(db, service, "insert into public.agents (id, name, role, phase, max_risk) values ('rogue', 'Rogue', 'r', 4, 'external')"), /check/);
  });
  it('adds a brand-new agent with one INSERT, runs it with sub-tasks and dependencies, and stops cycles', async () => {
    accepted(await as(db, service, "insert into public.agents (id, name, role, phase, max_risk, tool_scopes) values ('seo-agent', 'SEO Agent', 'future agent', 10, 'research', array['leads.read'])"));
    const [parent] = rows(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('seo-agent', 'seo.audit', 'Audit', 'agent') returning id"));
    const sub = async (title: string) => rows(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type, parent_task_id) values ('seo-agent', 'seo.step', $1, 'agent', $2) returning id", [title, parent.id]))[0].id as string;
    const a = await sub('step A');
    const b = await sub('step B');
    accepted(await as(db, service, "insert into public.agent_task_dependencies values ($1, $2)", [b, a])); // step B waits for step A
    // sub-tasks may share a kind, but a second top-level task of the same kind may not run alongside the first
    refused(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('seo-agent', 'seo.audit', 'dup', 'agent')"), /unique|duplicate/);
  });
  it('rejects task dependency cycles', async () => {
    const mk = async (k: string) => rows(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('lead-hunter', $1, 't', 'agent') returning id", [k]))[0].id as string;
    const [t1, t2, t3] = [await mk('k1'), await mk('k2'), await mk('k3')];
    accepted(await as(db, service, 'insert into public.agent_task_dependencies values ($1, $2)', [t2, t1]));
    accepted(await as(db, service, 'insert into public.agent_task_dependencies values ($1, $2)', [t3, t2]));
    refused(await as(db, service, 'insert into public.agent_task_dependencies values ($1, $2)', [t1, t3]), /cycle/);
    refused(await as(db, service, 'insert into public.agent_task_dependencies values ($1, $1)', [t1]), /check|cycle/);
  });
  it('allows only one live task per kind', async () => {
    accepted(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('lead-hunter', 'leads.daily', 'one', 'schedule')"));
    refused(await as(db, service, "insert into public.agent_tasks (agent_id, kind, title, requested_by_type) values ('lead-hunter', 'leads.daily', 'two', 'user')"), /unique|duplicate/);
  });
  it('refuses to store credentials in memory or settings', async () => {
    refused(await as(db, owner, "insert into public.memory (kind, content, source) values ('fact', 'my api key: sk-ant-abcdefghijklmnopqrstuvwxyz', 'user')"), /check/);
    refused(await as(db, owner, "insert into public.memory (kind, content, source) values ('fact', 'password: hunter2', 'user')"), /check/);
    refused(await as(db, owner, "insert into public.app_settings (key, value) values ('stripe_secret', '\"x\"')"), /check/);
    refused(await as(db, owner, "insert into public.app_settings (key, value) values ('anything', '\"sk-ant-api03-xyz\"')"), /check/);
  });
});

describe('lead data integrity', () => {
  it('rejects a second copy of the same business in the same city', async () => {
    refused(await as(db, service, `insert into public.businesses (name, normalized_name, normalized_city, industry, country, website_status, confidence, research_date, verification_date, provider)
      values ('Test Cafe', 'test cafe', 'austin', 'Cafes', 'United States', 'NO_WEBSITE_FOUND', 'high', current_date, current_date, 'test')`), /duplicate|unique/);
  });
  it('requires a website URL whenever a website exists', async () => {
    refused(await as(db, service, `insert into public.businesses (name, normalized_name, industry, country, website_status, confidence, research_date, verification_date, provider)
      values ('Has Site', 'has site', 'Cafes', 'United States', 'WEBSITE_EXISTS', 'high', current_date, current_date, 'test')`), /businesses_website_url_present/);
  });
  it('rejects an invalid lead stage and keeps the redesign list distinct', async () => {
    refused(await as(db, service, "update public.leads set stage = 'Maybe'"), /check/);
    refused(await as(db, service, "update public.leads set list = 'whatever'"), /check/);
    accepted(await as(db, service, "update public.leads set list = 'redesign'"));
  });
  it('never audits a site that does not exist', async () => {
    const [b] = await admin(db, 'select id from public.businesses limit 1');
    refused(await as(db, service, "insert into public.website_audits (business_id, kind) values ($1, 'existing_site')", [b.id]), /website_audits_existing_has_url/);
    accepted(await as(db, service, "insert into public.website_audits (business_id, kind) values ($1, 'opportunity_assessment')", [b.id]));
  });
});
