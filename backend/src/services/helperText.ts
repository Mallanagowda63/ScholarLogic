/**
 * Admin Helper: plain text rules, no AI and no outside service.
 * Reads SCLR codes, phone numbers, emails and names out of what the admin types or pastes,
 * scores how close a name is (for typos like "sakshm"), and picks the button a message asks for.
 * Nothing here touches the database, so it is easy to test.
 */

/** "SCLR045", "sclr 45", "Sclr-045", "SCLR45" and a bare "45" → "SCLR045". Anything else → '' */
export function sclrCodeFrom(raw: string): string {
  const s = String(raw || '').trim();
  const m = /^s\s*c\s*l\s*r\s*[-_.#:]?\s*0*(\d{1,5})$/i.exec(s);
  if (m) return formatSclr(m[1]);
  // Just the number from the card (up to 4 digits, so a phone number never looks like a code)
  if (/^0*\d{1,4}$/.test(s) && Number(s) > 0) return formatSclr(s);
  return '';
}

export const formatSclr = (digits: string | number) => `SCLR${String(Number(digits)).padStart(3, '0')}`;

/** Number part of a stored code ("SCLR045" and "SCLR45" both → 45), or null when it is not an SCLR code */
export function sclrNumber(code?: string | null): number | null {
  const m = /^SCLR0*(\d+)$/i.exec(String(code || '').trim());
  return m ? Number(m[1]) : null;
}

/** Indian mobile number in any format (+91 98765 43210, 098765-43210, 9876543210) → 10 digits, else '' */
export function phoneFrom(raw: string): string {
  const s = String(raw || '').trim();
  if (!/^[(+\d][\d\s\-+().]*$/.test(s)) return '';
  let d = s.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}

/** Digits of a phone as stored, reduced to the last 10 */
export const phoneDigits = (raw?: string | null) => {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length > 10 ? d.slice(-10) : d;
};

export const looksLikeEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(s || '').trim());

// --------------------------------------------------------------------------------------------
// Names
// --------------------------------------------------------------------------------------------

export const nameWords = (s: string) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** How far one typed word is from one name word: 0 = same, bigger = further, Infinity = not a match */
function wordScore(q: string, w: string): number {
  if (q === w) return 0;
  if (q.length >= 2 && w.startsWith(q)) return 0.3; // "var" → "varun"
  if (q.length >= 3 && w.includes(q)) return 0.6;
  const allowed = q.length <= 3 ? 0 : q.length <= 5 ? 1 : q.length <= 8 ? 2 : 3;
  const d = editDistance(q, w);
  if (d <= allowed) return 1 + d; // "sakshm" → "saksham"
  // Typo in the start of a longer name: "sakshm" → "sakshamkumar"
  if (q.length >= 4 && w.length > q.length) {
    const dp = editDistance(q, w.slice(0, q.length + 1));
    if (dp <= Math.max(1, allowed - 1)) return 2 + dp;
  }
  return Infinity;
}

/**
 * How close a typed name is to a full name. Every typed word must match one of the name's words.
 * Lower is closer; Infinity = no match. "varun" matches "Varun C" (0) and "Varun Kumar" (0).
 */
export function nameScore(query: string, fullName: string): number {
  const qs = nameWords(query);
  const ws = nameWords(fullName);
  if (!qs.length || !ws.length) return Infinity;
  let total = 0;
  for (const q of qs) {
    let best = Infinity;
    for (const w of ws) best = Math.min(best, wordScore(q, w));
    // Words run together: "sakshamk" vs "Saksham K"
    if (best === Infinity && q.length >= 5) {
      const joined = ws.join('');
      if (joined.startsWith(q)) best = 0.5;
      else if (editDistance(q, joined.slice(0, q.length)) <= 1) best = 2;
    }
    if (best === Infinity) return Infinity;
    total += best;
  }
  // A name with more extra words is a slightly worse match
  return total + Math.max(0, ws.length - qs.length) * 0.05;
}

// --------------------------------------------------------------------------------------------
// Pasted WhatsApp message or email
// --------------------------------------------------------------------------------------------

export type HelperIntent = 'LOGIN' | 'ID_CARD' | 'ATTENDANCE' | 'CERTIFICATE' | 'BATCH';

const INTENT_RULES: { intent: HelperIntent; label: string; re: RegExp }[] = [
  { intent: 'LOGIN', label: 'Send login email', re: /\blog\s*-?\s*in\b|\blogin\b|pass\s*word|pwd|can'?t\s+(log|sign)|cannot\s+(log|sign)|unable\s+to\s+(log|sign)|sign\s*in|user\s*id|login\s*id|credentials?/i },
  { intent: 'ID_CARD', label: 'ID card form status', re: /\bid\s*-?\s*card\b|identity\s+card|\bid\s+form\b/i },
  { intent: 'ATTENDANCE', label: 'Attendance', re: /attendance|absent|present|\bpunch|biometric|\bleave\b/i },
  { intent: 'CERTIFICATE', label: 'Certificates', re: /certificate|certification/i },
  { intent: 'BATCH', label: 'Batch info', re: /\bbatch|timing|class\s+time|schedule|\bslot\b/i },
];

/** Which buttons the message asks for, in the order of the rules */
export function intentsIn(text: string): { intent: HelperIntent; label: string }[] {
  return INTENT_RULES.filter((r) => r.re.test(String(text || ''))).map(({ intent, label }) => ({ intent, label }));
}

const NAME_STOP = new Set([
  'sir', 'madam', 'mam', 'maam', 'maa', 'ma', 'mem', 'hi', 'hello', 'hii', 'hey', 'dear', 'team', 'please', 'pls', 'plz', 'kindly', 'thanks', 'thank', 'you', 'regards',
  'student', 'from', 'the', 'and', 'my', 'is', 'am', 'i', 'here', 'this', 'not', 'able', 'unable', 'to', 'login', 'log', 'in', 'password', 'id', 'card', 'batch', 'course',
  'sclr', 'scholarlogic', 'scholar', 'logic', 'good', 'morning', 'evening', 'afternoon', 'ok', 'okay', 'yes', 'no', 'for', 'of', 'with', 'phone', 'number', 'email', 'mail',
  'name', 'ph', 'mob', 'mobile', 'whatsapp', 'can', 'cant', 'cannot', 'help', 'me', 'joined', 'new', 'attendance', 'certificate', 'timing', 'today', 'tomorrow', 'yesterday',
]);

/** Keep up to 3 real-looking name words ("Varun C." → "Varun C") */
function cleanName(raw: string): string {
  const words = String(raw || '')
    .replace(/[^A-Za-z\s.]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/\.+$/, ''))
    .filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    if (NAME_STOP.has(w.toLowerCase())) {
      if (out.length) break;
      continue;
    }
    out.push(w);
    if (out.length === 3) break;
  }
  const name = out.join(' ');
  return /[A-Za-z]{3,}/.test(name) ? name : '';
}

export interface MessageFacts {
  codes: string[];
  phones: string[];
  emails: string[];
  names: string[];
  intents: { intent: HelperIntent; label: string }[];
}

/** Every SCLR code, phone number, email and likely name in a pasted message */
export function factsFromMessage(text: string): MessageFacts {
  const t = String(text || '');
  const codes = new Set<string>();
  for (const m of t.matchAll(/\bs\s*c\s*l\s*r\s*[-_.#:]?\s*(\d{1,5})\b/gi)) codes.add(formatSclr(m[1]));
  // "ID 245", "ID no: 245", "id card 245"
  for (const m of t.matchAll(/\bid\s*(?:card)?\s*(?:no\.?|number|num)?\s*[:\-#]?\s*(\d{1,4})\b/gi)) codes.add(formatSclr(m[1]));

  const emails = new Set<string>();
  for (const m of t.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) emails.add(m[0].toLowerCase());

  const phones = new Set<string>();
  // Runs of digits with spaces, dashes or brackets between them, optionally +91 / 0 in front
  for (const m of t.matchAll(/(?:\+?\s*91[\s\-]*|\b0)?[6-9](?:[\s\-().]*\d){9}\b/g)) {
    const p = phoneFrom(m[0].replace(/^\s+/, ''));
    if (p) phones.add(p);
  }

  const names = new Set<string>();
  const add = (raw: string) => {
    const n = cleanName(raw);
    if (n) names.add(n);
  };
  // WhatsApp export header: "[24/12/26, 10:15 am] Varun C: message" or "24/12/2026, 10:15 - Varun C: message"
  for (const m of t.matchAll(/^\s*\[?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\]?\s*-?\s*([^:\n]{2,40}):/gim)) {
    if (!/[0-9+]{6,}/.test(m[1])) add(m[1]);
  }
  for (const m of t.matchAll(/\b(?:my\s+name\s+is|name\s*[:\-]|i\s+am|i'm|this\s+is|it'?s|myself)\s+([A-Za-z][A-Za-z.\s]{1,40})/gi)) add(m[1]);
  // Sign-off: "Thanks,\nVarun Kumar" / "Regards - Saksham"
  for (const m of t.matchAll(/\b(?:thanks|thank\s+you|regards|warm\s+regards)[,!.\s\-]*\n?\s*([A-Z][A-Za-z.]+(?:\s+[A-Z][A-Za-z.]*){0,2})\s*$/gm)) add(m[1]);

  return { codes: [...codes], phones: [...phones], emails: [...emails], names: [...names], intents: intentsIn(t) };
}

// --------------------------------------------------------------------------------------------
// "How do I...?" help
// --------------------------------------------------------------------------------------------

export interface HowTo {
  id: string;
  title: string;
  keywords: string[];
  steps: string[];
  path: string;
  button: string;
}

export const HOW_TO: HowTo[] = [
  {
    id: 'add-student',
    title: 'Add a new student',
    keywords: ['add student', 'new student', 'create student', 'admission', 'join'],
    steps: ['Open Students.', 'Press "Add Student" at the top.', 'Type the name, phone and email, and pick the course.', 'Press Save. The student gets a Student ID.', 'Give the ID card from the ID Card Form page when they fill the form.'],
    path: '/admin/students',
    button: 'Open Students',
  },
  {
    id: 'change-batch',
    title: 'Change a student\'s batch',
    keywords: ['change batch', 'move batch', 'shift batch', 'reallocate', 'batch change', 'timing change'],
    steps: ['Type the student\'s SCLR code or name in the search box above.', 'Open the student.', 'Press "Change batch" next to the batch.', 'Pick the new batch and write the reason.', 'Press Yes to confirm.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'add-to-batch',
    title: 'Put a student in a batch',
    keywords: ['add to batch', 'allocate', 'assign batch', 'join batch'],
    steps: ['Search the student in the box above and open them.', 'Press "Add to batch".', 'Pick the batch from the list.', 'Press Yes to confirm.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'send-login',
    title: 'Send a student their login',
    keywords: ['send login', 'resend login', 'password', 'forgot password', 'cant login', 'login email', 'login details'],
    steps: ['Search the student in the box above and open them.', 'Check the email shown is right. Change it first if it is wrong.', 'Press "Send login email".', 'Press Yes. The student gets their Login ID and password by email.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'verify-id-card',
    title: 'Verify and give an ID card',
    keywords: ['verify id card', 'id card', 'give id card', 'id card form', 'sclr code'],
    steps: ['Open "ID Card Form".', 'Find the answer waiting for a check.', 'Check the name, phone and email.', 'Press "Verify & give ID card". The next SCLR code is given and the login is emailed.'],
    path: '/admin/id-card-form',
    button: 'Open ID Card Form',
  },
  {
    id: 'verify-registration',
    title: 'Verify a new registration',
    keywords: ['verify registration', 'registration', 'new registration', 'google form', 'details form'],
    steps: ['Open "New Registrations".', 'Open the waiting registration.', 'Pick the course if it is empty.', 'Press "Verify". If the same student already exists, they are linked, not made twice.'],
    path: '/admin/registrations',
    button: 'Open New Registrations',
  },
  {
    id: 'change-phone-email',
    title: 'Change a student\'s phone or email',
    keywords: ['change phone', 'change email', 'update phone', 'update email', 'wrong email', 'wrong number', 'mobile change'],
    steps: ['Search the student in the box above and open them.', 'Press "Change phone" or "Change email".', 'Type the new one.', 'Press Yes to confirm.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'change-course',
    title: 'Give or change a student\'s course',
    keywords: ['change course', 'give course', 'no course', 'course change', 'assign course'],
    steps: ['Search the student in the box above and open them.', 'Press "Change course".', 'Pick the course.', 'Press Yes to confirm.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'hold-drop',
    title: 'Put a student on hold, drop or rejoin them',
    keywords: ['hold', 'on hold', 'drop', 'dropped', 'rejoin', 'status', 'discontinue', 'break'],
    steps: ['Search the student in the box above and open them.', 'Press "Change status".', 'Pick On hold, Dropped, Rejoined or Active and write the reason.', 'Press Yes to confirm.'],
    path: '/admin/helper',
    button: 'Open Helper',
  },
  {
    id: 'attendance',
    title: 'See a student\'s attendance',
    keywords: ['attendance', 'absent', 'present', 'punch', 'biometric'],
    steps: ['Search the student in the box above and open them.', 'Look at the "Attendance" box: eSSL punches and online check-ins.', 'Press "Open attendance" to see the full list.'],
    path: '/admin/attendance',
    button: 'Open Attendance',
  },
  {
    id: 'essl-sync',
    title: 'Check the eSSL machine is syncing',
    keywords: ['essl', 'sync', 'machine', 'biometric not working', 'punches missing'],
    steps: ['Look at "eSSL sync" in Today\'s work on the Helper page.', 'Red means no sync for over a day.', 'Open "eSSL Integration" and check the helper on the office laptop is running.'],
    path: '/admin/essl',
    button: 'Open eSSL Integration',
  },
  {
    id: 'exams',
    title: 'See a student\'s exam marks',
    keywords: ['exam', 'marks', 'score', 'result', 'test'],
    steps: ['Search the student in the box above and open them.', 'Look at the "Exams" box.', 'Press "Open exams" for all exams.'],
    path: '/admin/exams',
    button: 'Open Exams',
  },
];

/** Help topics for what was typed ("how to change batch", "send login"), best first */
export function howToFor(query: string, limit = 3): HowTo[] {
  const q = String(query || '')
    .toLowerCase()
    .replace(/\bhow\s+(do|can|to)\s+(i\s+)?|\?/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (q.length < 3) return [];
  const qWords = q.split(' ').filter((w) => w.length >= 3);
  const scored = HOW_TO.map((h) => {
    let score = 0;
    for (const k of h.keywords) {
      if (q.includes(k)) score += 3 + k.length / 10;
      else if (k.includes(q)) score += 2;
    }
    const hay = `${h.title} ${h.keywords.join(' ')}`.toLowerCase();
    for (const w of qWords) if (hay.includes(w)) score += 0.5;
    return { h, score };
  })
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.h);
}
