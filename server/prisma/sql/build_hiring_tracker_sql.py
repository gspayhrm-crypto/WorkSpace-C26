# Build SQL that loads the "Manpower List" Excel into HiringTrackerCandidate.
# Usage: python3 -I build_tracker_sql.py <xlsx> <out.sql>
# Phone kept; Aadhaar, date of birth and father's name are deliberately NOT loaded.
import sys, re, datetime, openpyxl

src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, data_only=True)
rows = []

def s(v):
    if v is None: return None
    if isinstance(v, float) and v.is_integer(): v = int(v)
    t = re.sub(r'\s+', ' ', str(v)).strip()
    return None if t in ('', '-') else t

def d(v):
    if isinstance(v, datetime.datetime): return v.date().isoformat()
    t = s(v)
    if not t: return None
    m = re.match(r'(\d{1,2})[./-](\d{1,2})[./-](\d{4})$', t)
    return f'{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}' if m else None

def add(**kw):
    rows.append(kw)

def location(remark):
    r = (remark or '').lower()
    if 'vietnom' in r or 'vietnam' in r: return 'Training in Vietnam'
    if 'chennai' in r: return 'Chennai office'
    if 'factory' in r: return 'Factory'
    return None

def joined_sheet(name, category):
    for i, r in enumerate(wb[name].iter_rows(min_row=1, values_only=True), 1):
        if not r or not isinstance(r[0], (int, float)) or not s(r[2]): continue
        add(empCode=s(r[1]), name=s(r[2]), gender=s(r[3]), department=s(r[4]), designation=s(r[5]),
            category=category, status='joined', remark=s(r[7]), workLocation=location(s(r[7])),
            joiningDate=d(r[6]), sourceSheet=name, sourceRow=i)

joined_sheet('Joined staff', 'staff')
joined_sheet('Joined worker', 'worker')

for i, r in enumerate(wb['EXPAT JOINED'].iter_rows(values_only=True), 1):
    t = s(r[1]) if len(r) > 1 else None
    if not t: continue
    m = re.match(r'^(.*?)\s*\(([A-Z]{2})\)\s*(?:[–-]\s*(.*))?$', t)
    name, country, note = (m.group(1), m.group(2), m.group(3)) if m else (t, None, None)
    rank = re.search(r'current rank\s+(.*)$', note or '')
    add(name=name.strip(), category='expat', status='joined', country=country, remark=note,
        designation=rank.group(1).strip() if rank else 'Expat', sourceSheet='EXPAT JOINED', sourceRow=i)

def offer_sheet(name, status):
    for i, r in enumerate(wb[name].iter_rows(values_only=True), 1):
        if not r or not isinstance(r[0], (int, float)) or not s(r[1]): continue
        add(name=s(r[1]), gender=s(r[2]), department=s(r[3]), designation=s(r[4]), category='staff', status=status,
            remark=s(r[5]), expectedJoiningDate=d(r[6]) if len(r) > 6 else None, sourceSheet=name, sourceRow=i)

offer_sheet('off send to join', 'offer_sent')
offer_sheet('2nd Wave', 'second_wave')
offer_sheet('offer to send staf', 'offer_to_send')

for i, r in enumerate(wb['Candidate on Hold'].iter_rows(min_row=2, values_only=True), 2):
    if not r or not s(r[0]): continue
    remark = s(r[4])
    add(name=s(r[0]), gender=s(r[1]), department=s(r[2]), designation=s(r[3]), category='staff',
        status='not_to_appoint' if remark and 'not to appoint' in remark.lower() else 'on_hold',
        remark=remark, sourceSheet='Candidate on Hold', sourceRow=i)

def worker(r, i, sheet, status, remark_extra=None):
    st, rem = s(r[11]), s(r[12])
    dept = 'QC' if st and 'qc' in st.lower() else 'Admin - Housekeeping' if st and 'housekeeping' in st.lower() else 'Not assigned yet'
    exp = s(r[6])
    if exp and re.match(r'^\d+(\.\d+)?$', exp): exp = f'{exp} yr'
    extra = '; '.join(x for x in [f'Interview: {st}' if st else None,
                                   f'Process: {s(r[15])}' if len(r) > 15 and s(r[15]) else None,
                                   remark_extra] if x)
    add(name=s(r[2]), department=dept, designation=rem or 'Operator', category='worker', status=status,
        remark=extra or None, interviewDate=d(r[1]), qualification=s(r[5]), experience=exp, village=s(r[10]),
        phone=s(r[8]), sourceSheet=sheet, sourceRow=i)

offer_keys = []
for i, r in enumerate(wb['offer to send worker'].iter_rows(min_row=2, values_only=True), 2):
    if not r or not s(r[2]): continue
    offer_keys.append((s(r[2]), s(r[8])))
from collections import Counter
dup = {k for k, v in Counter(offer_keys).items() if v > 1}
for i, r in enumerate(wb['offer to send worker'].iter_rows(min_row=2, values_only=True), 2):
    if not r or not s(r[2]): continue
    worker(r, i, 'offer to send worker', 'offer_to_send',
           'Possible duplicate row in Excel (same name and phone)' if (s(r[2]), s(r[8])) in dup else None)

okeys = set(offer_keys)
MAP = {'reserve': 'reserve', 'hold': 'on_hold', 'rejected': 'rejected'}
for i, r in enumerate(wb['Worker interview data base'].iter_rows(min_row=2, values_only=True), 2):
    if not r or not s(r[2]) or (s(r[2]), s(r[8])) in okeys: continue
    st = (s(r[11]) or '').lower()
    if st in MAP: worker(r, i, 'Worker interview data base', MAP[st])
    elif st == 'joined':
        # already loaded from "Joined worker": add interview details to that row
        for x in rows:
            if x['sourceSheet'] == 'Joined worker' and x['name'].lower().startswith(s(r[2]).lower()):
                x.update(interviewDate=d(r[1]), qualification=s(r[5]), village=s(r[10]), phone=s(r[8]))

COLS = ['empCode', 'name', 'gender', 'department', 'designation', 'category', 'status', 'remark', 'workLocation', 'country',
        'joiningDate', 'expectedJoiningDate', 'interviewDate', 'qualification', 'experience', 'village', 'phone', 'sourceSheet', 'sourceRow']
def lit(v):
    if v is None: return 'NULL'
    if isinstance(v, int): return str(v)
    return "'" + str(v).replace("'", "''") + "'"
with open(out, 'w') as f:
    f.write('-- Candidate Hiring Tracker: load "Manpower List on 12-12-2026" Excel. Generated by build_tracker_sql.py\n')
    f.write('-- Phone kept; Aadhaar, date of birth and father\'s name not loaded (user choice 2026-12-17).\n')
    f.write('BEGIN;\nDELETE FROM "HiringTrackerCandidate" WHERE "sourceSheet" <> \'Added in app\' OR "sourceSheet" IS NULL;\n')
    f.write('INSERT INTO "HiringTrackerCandidate" (' + ', '.join(f'"{c}"' for c in COLS) + ', "updatedBy", "updatedAt") VALUES\n')
    f.write(',\n'.join('(' + ', '.join(lit(r.get(c)) for c in COLS) + ", 'Excel import', CURRENT_TIMESTAMP)" for r in rows))
    f.write(';\nCOMMIT;\n')
c = Counter((r['status'], r['category']) for r in rows)
print(len(rows)); [print(k, v) for k, v in sorted(c.items())]
