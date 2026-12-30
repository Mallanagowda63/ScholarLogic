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

// --------------------------------------------------------------------------------------------
// Questions: "how many did login yet", "who has no course", "how many absent today"
// Fixed patterns only. Each one is answered with a count and a list.
// --------------------------------------------------------------------------------------------

export type QuestionId =
  | 'NOT_LOGGED_IN'
  | 'LOGIN_SENT_NOT_USED'
  | 'LOGIN_NOT_SENT'
  | 'LOGGED_IN'
  | 'LOGIN_OFF'
  | 'ABSENT_TODAY'
  | 'PRESENT_TODAY'
  | 'NO_COURSE'
  | 'NO_EMAIL'
  | 'NO_PHONE'
  | 'NO_ID_CARD'
  | 'NO_BATCH'
  | 'NEEDS_BATCH'
  | 'ON_HOLD'
  | 'ASSIGNED_NOT_ATTENDING'
  | 'DROPPED'
  | 'REJOINED'
  | 'ACTIVE'
  | 'ONLINE'
  | 'OFFLINE'
  | 'REG_PENDING'
  | 'ID_CARD_WAITING'
  | 'IN_COURSE_OR_BATCH'
  | 'TOTAL'
  | 'OVERVIEW'
  | 'COURSES'
  | 'BATCHES_RUNNING'
  | 'BATCHES_UPCOMING'
  | 'BATCHES'
  | 'TRAINERS'
  | 'STAFF'
  | 'EXAMS'
  | 'JOBS'
  | 'PLACED'
  | 'CERTIFICATES';

const NOT = String.raw`(?:not|never|n't|did\s*n'?t|didnt|dont|don'?t|yet\s+to|haven'?t|havent|hasn'?t|without)`;
const LOGIN = String.raw`(?:log\s*-?\s*(?:in|ged\s*in)|login|loged\s*in|sign(?:ed)?\s*-?\s*in)`;

// Order matters: the first rule that fits wins ("not logged in" before "logged in")
const QUESTION_RULES: { id: QuestionId; re: RegExp }[] = [
  { id: 'OVERVIEW', re: /summary|overview|overall|full\s+details?|lms\s+(status|details?|report)|status\s+of\s+(the\s+)?(lms|institute|scholarlogic)|today'?s?\s+(report|summary)|how\s+is\s+(the\s+)?(lms|institute)/i },
  { id: 'LOGIN_SENT_NOT_USED', re: new RegExp(`(sent|shared|got).{0,25}${LOGIN}.{0,25}${NOT}|${LOGIN}.{0,15}(sent|shared).{0,25}${NOT}.{0,10}(used|logged|login)`, 'i') },
  { id: 'LOGIN_NOT_SENT', re: new RegExp(`${LOGIN}.{0,20}(not|never)\\s+(sent|shared|emailed)|${NOT}.{0,10}(got|received|get).{0,15}${LOGIN}`, 'i') },
  { id: 'LOGIN_OFF', re: new RegExp(`${LOGIN}.{0,20}(off|blocked|disabled|switched\\s+off)|access.{0,10}(off|removed|blocked)`, 'i') },
  { id: 'NOT_LOGGED_IN', re: new RegExp(`${NOT}.{0,20}${LOGIN}|${LOGIN}.{0,10}${NOT}`, 'i') },
  { id: 'LOGGED_IN', re: new RegExp(`${LOGIN}`, 'i') },
  { id: 'ASSIGNED_NOT_ATTENDING', re: /assigned.{0,20}not\s+(attend|com)|not\s+attending|never\s+(attend|came)|stopped\s+coming/i },
  { id: 'ABSENT_TODAY', re: /absent|not\s+(came|come|present)|didn'?t\s+come|missing\s+today|no\s+punch/i },
  { id: 'PRESENT_TODAY', re: /present|came\s+today|punched|attended\s+today/i },
  { id: 'NO_COURSE', re: /(no|without|not\s+have|don'?t\s+have|missing)\s+(a\s+)?course|course\s+(not\s+)?(missing|empty|not\s+(given|assigned|set))/i },
  { id: 'NEEDS_BATCH', re: /needs?\s+(a\s+)?batch|planned\s+time\s+(is\s+)?over|time\s+over|sheet\s+.*(over|expired|ended)|put\s+in\s+(a\s+)?batch/i },
  { id: 'NO_BATCH', re: /(no|without|not\s+in\s+(a|any)|not\s+have|missing)\s+(a\s+)?batch|batch\s+not\s+(given|assigned|allocated)/i },
  { id: 'NO_EMAIL', re: /(no|without|missing|not\s+have)\s+(an?\s+)?(e-?mail|mail)/i },
  { id: 'NO_PHONE', re: /(no|without|missing|not\s+have)\s+(a\s+)?(phone|mobile|number)/i },
  { id: 'NO_ID_CARD', re: /(no|without|missing|not\s+(have|got))\s+(an?\s+)?(id\s*card|sclr)/i },
  { id: 'REG_PENDING', re: /registration.{0,20}(pending|waiting|not\s+verified|to\s+verify)|(pending|waiting|unverified).{0,15}registration/i },
  { id: 'ID_CARD_WAITING', re: /id\s*card.{0,20}(pending|waiting|form)|(pending|waiting).{0,15}id\s*card/i },
  { id: 'BATCHES_RUNNING', re: /(running|ongoing|current|active|live)\s+batch|batch(es)?\s+(running|going\s+on|ongoing)/i },
  { id: 'BATCHES_UPCOMING', re: /(upcoming|next|new|starting)\s+batch|batch(es)?\s+(starting|start\s+soon|upcoming)/i },
  { id: 'BATCHES', re: /\bbatches\b|all\s+batch|batch\s+list/i },
  { id: 'COURSES', re: /\bcourses\b|all\s+course|course\s+list|which\s+course/i },
  { id: 'TRAINERS', re: /trainers?|faculty|teachers?|mentors?|instructors?/i },
  { id: 'STAFF', re: /\bstaff\b|\badmins?\b|placement\s+(team|managers?)/i },
  { id: 'PLACED', re: /\bplaced\b|placements?|selected|\boffers?\b|got\s+(a\s+)?job/i },
  { id: 'JOBS', re: /\bjobs?\b|openings?|vacanc|\bdrives?\b|hiring/i },
  { id: 'EXAMS', re: /\bexams?\b|\btests?\b|quiz/i },
  { id: 'CERTIFICATES', re: /certificates?/i },
  { id: 'ON_HOLD', re: /on\s*-?\s*hold|\bhold\b|\bpaused?\b/i },
  { id: 'DROPPED', re: /dropp?ed|drop\s*out|discontinu|\bleft\b|\bquit\b/i },
  { id: 'REJOINED', re: /re\s*-?\s*join/i },
  { id: 'ONLINE', re: /\bonline\b/i },
  { id: 'OFFLINE', re: /\boffline\b|class\s*room|in\s*-?\s*person/i },
  { id: 'ACTIVE', re: /\bactive\b/i },
];

const QUESTION_START = /^\s*(how\s+many|how\s+much|count|number\s+of|total|who|whom|which|list|show|give|tell|get|find|any|all|students?\s+(who|with|without|not|that|in|on))\b/i;

/** The fixed question this text asks, or null when it is not a question we know */
export function questionFrom(raw: string): { id: QuestionId; arg?: string } | null {
  const q = String(raw || '').trim();
  if (!q) return null;
  const asked = QUESTION_START.test(q) || q.includes('?');
  const rule = QUESTION_RULES.find((r) => r.re.test(q));
  // Short LMS phrases ("running batches", "open jobs") count too; short student phrases ("send login") stay a search
  const lmsTopic: QuestionId[] = ['OVERVIEW', 'BATCHES_RUNNING', 'BATCHES_UPCOMING', 'BATCHES', 'COURSES', 'TRAINERS', 'STAFF', 'EXAMS', 'JOBS', 'PLACED', 'CERTIFICATES', 'REG_PENDING', 'ID_CARD_WAITING'];
  if (rule && (asked || q.split(/\s+/).length >= 3 || (lmsTopic.includes(rule.id) && q.split(/\s+/).length >= 2))) return { id: rule.id };
  if (!asked) return null;
  // "how many students in cloud computing" / "how many in batch PY-B01"
  const m = /\b(?:in|of|for|doing|joined|under|from)\s+(?:the\s+)?(?:batch\s+|course\s+)?([a-z0-9][a-z0-9 .+#&\-]{1,60}?)\s*(?:course|batch)?\s*\??\s*$/i.exec(q);
  if (m && !/^(total|all|today|now|students?)$/i.test(m[1].trim())) return { id: 'IN_COURSE_OR_BATCH', arg: m[1].trim() };
  if (/\bstudents?\b|\btotal\b/i.test(q)) return { id: 'TOTAL' };
  return null;
}

/** Reads like a question ("how many…", "who…", "…?") rather than a name or code */
export const looksLikeQuestion = (raw: string) => QUESTION_START.test(String(raw || '').trim()) || /\?\s*$/.test(String(raw || '')) || /^\s*(what|when|where|why|is|are|can|do|does|did)\b/i.test(String(raw || ''));
