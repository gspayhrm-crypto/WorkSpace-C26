// Candidate Hiring Tracker API — people from the "Manpower List" Excel (joined, offers sent, 2nd wave,
// offer to send, on hold, reserve...). Separate from the Recruitment Management candidate tracking
// (HiringCandidate): nothing here reads or writes those tables.
const router = require('express').Router();
const { z } = require('zod');
const { PrismaClient } = require('@prisma/client');
const { requireAuth } = require('../middleware/auth');

const prisma = new PrismaClient();

const STATUSES = ['joined', 'offer_sent', 'second_wave', 'offer_to_send', 'on_hold', 'not_to_appoint', 'reserve', 'rejected'];
const STATUS_LABEL = {
  joined: 'Joined',
  offer_sent: 'Offer sent, yet to join',
  second_wave: 'Offer sent, 2nd wave',
  offer_to_send: 'Offer to send',
  on_hold: 'On hold',
  not_to_appoint: 'Not to appoint',
  reserve: 'Reserve',
  rejected: 'Rejected',
};
const CATEGORIES = ['staff', 'worker', 'expat'];
const CATEGORY_LABEL = { staff: 'Staff', worker: 'Worker', expat: 'Expat' };

const canRead = (u) => !!u && ['hr_admin', 'admin', 'management'].includes(u.role);
const canWrite = (u) => !!u && ['hr_admin', 'admin'].includes(u.role);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
function wrap(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
      if (err.name === 'ZodError') return res.status(400).json({ error: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; ') });
      next(err);
    }
  };
}
const emit = (req) => req.app.get('io')?.emit('hiring:update', {});
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const roleKey = (s) => clean(s).toLowerCase();

router.use(requireAuth);
router.use((req, res, next) => (canRead(req.user) ? next() : res.status(403).json({ error: 'Only HR and Management can open the Candidate Hiring Tracker.' })));

function decorate(c) {
  return { ...c, statusLabel: STATUS_LABEL[c.status] || c.status, categoryLabel: CATEGORY_LABEL[c.category] || c.category };
}

router.get('/meta', (req, res) => {
  res.json({
    statuses: STATUSES.map((value) => ({ value, label: STATUS_LABEL[value] })),
    categories: CATEGORIES.map((value) => ({ value, label: CATEGORY_LABEL[value] })),
    canEdit: canWrite(req.user),
  });
});

router.get('/', wrap(async (req, res) => {
  const { status, category, department, designation, q } = req.query;
  const where = {};
  if (status) where.status = String(status);
  if (category) where.category = String(category);
  if (department) where.department = String(department);
  if (designation) where.designation = String(designation);
  if (q) {
    const s = String(q);
    where.OR = ['name', 'empCode', 'department', 'designation', 'remark'].map((f) => ({ [f]: { contains: s, mode: 'insensitive' } }));
  }
  const items = await prisma.hiringTrackerCandidate.findMany({ where, orderBy: [{ status: 'asc' }, { name: 'asc' }] });
  res.json({ items: items.map(decorate), total: items.length });
}));

// Summary: status × category table (like the Excel "Summary" sheet) + every role with the names and status of its people
router.get('/summary', wrap(async (req, res) => {
  const all = await prisma.hiringTrackerCandidate.findMany({
    select: { id: true, name: true, empCode: true, department: true, designation: true, category: true, status: true, joiningDate: true, expectedJoiningDate: true, remark: true },
    orderBy: { name: 'asc' },
  });
  const statusRows = STATUSES.map((s) => {
    const row = { status: s, label: STATUS_LABEL[s], staff: 0, worker: 0, expat: 0, total: 0 };
    for (const c of all) if (c.status === s) { row[c.category] = (row[c.category] || 0) + 1; row.total += 1; }
    return row;
  }).filter((r) => r.total > 0);
  const totals = { staff: 0, worker: 0, expat: 0, total: all.length };
  for (const c of all) totals[c.category] = (totals[c.category] || 0) + 1;

  const roles = new Map();
  for (const c of all) {
    const label = clean(c.designation) || 'Role not given';
    const k = roleKey(label);
    const r = roles.get(k) || { role: label, total: 0, counts: {}, people: [] };
    r.total += 1;
    r.counts[c.status] = (r.counts[c.status] || 0) + 1;
    r.people.push({ ...decorate(c) });
    roles.set(k, r);
  }
  const order = (s) => STATUSES.indexOf(s);
  const byRole = [...roles.values()]
    .map((r) => ({ ...r, people: r.people.sort((a, b) => order(a.status) - order(b.status) || a.name.localeCompare(b.name)) }))
    .sort((a, b) => (b.counts.joined || 0) - (a.counts.joined || 0) || b.total - a.total || a.role.localeCompare(b.role));

  res.json({ statusRows, totals, byRole, statuses: STATUSES.map((value) => ({ value, label: STATUS_LABEL[value] })) });
}));

const dateField = z.union([z.string(), z.null()]).optional().transform((v) => (v ? new Date(v) : v === null || v === '' ? null : undefined));
const body = z.object({
  empCode: z.string().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(160),
  gender: z.string().max(20).nullable().optional(),
  department: z.string().max(160).nullable().optional(),
  designation: z.string().max(160).nullable().optional(),
  category: z.enum(CATEGORIES).default('staff'),
  status: z.enum(STATUSES).default('offer_to_send'),
  remark: z.string().max(1000).nullable().optional(),
  workLocation: z.string().max(160).nullable().optional(),
  country: z.string().max(40).nullable().optional(),
  joiningDate: dateField,
  expectedJoiningDate: dateField,
  interviewDate: dateField,
  qualification: z.string().max(160).nullable().optional(),
  experience: z.string().max(80).nullable().optional(),
  village: z.string().max(160).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
});

function requireWrite(req) { if (!canWrite(req.user)) throw new HttpError(403, 'Only HR can change the Candidate Hiring Tracker.'); }
const who = (req) => req.user.name || req.user.email || `User ${req.user.id}`;

router.post('/', wrap(async (req, res) => {
  requireWrite(req);
  const data = body.parse(req.body || {});
  const c = await prisma.hiringTrackerCandidate.create({ data: { ...data, sourceSheet: 'Added in app', createdById: req.user.id, updatedBy: who(req) } });
  emit(req);
  res.status(201).json(decorate(c));
}));

router.put('/:id', wrap(async (req, res) => {
  requireWrite(req);
  const id = Number(req.params.id);
  const data = body.partial().parse(req.body || {});
  const found = await prisma.hiringTrackerCandidate.findUnique({ where: { id } });
  if (!found) throw new HttpError(404, 'Candidate not found.');
  const c = await prisma.hiringTrackerCandidate.update({ where: { id }, data: { ...data, updatedBy: who(req) } });
  emit(req);
  res.json(decorate(c));
}));

router.delete('/:id', wrap(async (req, res) => {
  requireWrite(req);
  const id = Number(req.params.id);
  const found = await prisma.hiringTrackerCandidate.findUnique({ where: { id } });
  if (!found) throw new HttpError(404, 'Candidate not found.');
  await prisma.hiringTrackerCandidate.delete({ where: { id } });
  emit(req);
  res.json({ ok: true });
}));

module.exports = router;
